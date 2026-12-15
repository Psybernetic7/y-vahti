// The 3D view of Keskustori: the scan (Gaussian splat) in the middle, the city's building tiles around it.
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { aerialPhoto, type PhotoSource } from './aerial';
import { groundZ } from './geo';
import { heightAt, streetMap, type GroundPoint } from './streets';

// The part of the scan that tools/ cropped, in local metres. Tile buildings are cut away inside it.
const SCAN = { x0: -85, x1: 160, y0: -49, y1: 217 };
const TILES = ['keskustori_tile1.glb', 'keskustori_tile2.glb', 'keskustori_tile3.glb', 'keskustori_tile4.glb'];
const PHOTO = { x0: -1150, x1: 1150, y0: -1000, y1: 1300 }; // the same area as the street map
const NIGHT = new THREE.Color(0x070d1c);
const DAY = new THREE.Color(0x9fb4c8);

/** Like groundZ, but at street level where that would give a roof or a tree top. */
function streetZ(x: number, y: number): number {
  const around: number[] = [];
  for (let dx = -45; dx <= 45; dx += 7.5)
    for (let dy = -45; dy <= 45; dy += 7.5) {
      const [px, py] = [x + dx, y + dy];
      if (px > SCAN.x0 && px < SCAN.x1 && py > SCAN.y0 && py < SCAN.y1) around.push(groundZ(px, py));
    }
  around.sort((a, b) => a - b);
  const street = around[Math.floor(around.length * 0.15)];
  const here = groundZ(x, y);
  return Math.abs(here - street) < 1.5 ? here : street;
}

export class Twin {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.5, 4000);
  readonly controls: MapControls;
  /** Holds everything in scan-local metres (z up); turned so three.js sees y up. */
  readonly local = new THREE.Group();
  readonly tiles = new THREE.Group();
  readonly spark: SparkRenderer;
  scan: SplatMesh | null = null;

  private readonly tileMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly fill = new THREE.MeshBasicMaterial({ color: 0x0c1526 });
  private readonly plain = new THREE.Mesh(new THREE.CircleGeometry(1800, 64), this.fill);
  private readonly bases: GroundPoint[] = []; // x, y and foot of every tile building
  private ground: THREE.Object3D = this.plain; // the plain ground, then the street map
  private readonly photos: Partial<Record<PhotoSource, THREE.Mesh[]>> = {}; // around the scan, then the square itself
  private aerial: PhotoSource | null = null;
  night = 0.7; // 0-1, changed with setNight
  private readonly frame: ((dt: number, t: number) => void)[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.renderer.localClippingEnabled = true;
    this.spark = new SparkRenderer({ renderer: this.renderer });
    this.scene.add(this.spark, this.local);
    this.scene.fog = new THREE.Fog(NIGHT, 350, 1500);
    this.scene.background = new THREE.Color();
    this.local.rotation.x = -Math.PI / 2;
    this.local.add(this.tiles);

    const target = this.world(20, 60, groundZ(20, 60));
    this.camera.position.copy(target).add(new THREE.Vector3(70, 110, 190));
    this.controls = new MapControls(this.camera, canvas);
    this.controls.target.copy(target);
    this.controls.maxPolarAngle = Math.PI / 2 - 0.03;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 900;
    this.controls.enableDamping = true;

    const resize = () => {
      this.renderer.setSize(innerWidth, innerHeight, false);
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
    };
    addEventListener('resize', resize);
    resize();
    this.setNight(this.night);

    let last = performance.now();
    this.renderer.setAnimationLoop((now) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      this.controls.update();
      for (const f of this.frame) f(dt, now / 1000);
      this.renderer.render(this.scene, this.camera);
    });
  }

  onFrame(f: (dt: number, t: number) => void): void {
    this.frame.push(f);
  }

  /** Scan-local metres to three.js world coordinates. */
  world(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, z, -y);
  }

  /** Keeps a page label above a scan-local spot. */
  pin(label: HTMLElement, x: number, y: number, z: number, show = true): void {
    const v = this.world(x, y, z).project(this.camera);
    label.hidden = !show || v.z > 1;
    if (label.hidden) return;
    label.style.transform = `translate(${((v.x + 1) / 2) * innerWidth}px, ${((1 - v.y) / 2) * innerHeight}px) translate(-50%, -100%)`;
  }

  async loadScan(file: string, onProgress: (share: number) => void): Promise<void> {
    const scan = new SplatMesh({
      url: `/twin/${file}`,
      lod: true, // Spark picks how many splats to draw by distance
      onProgress: (e) => e.lengthComputable && onProgress(e.loaded / e.total),
    });
    this.local.add(scan);
    await scan.initialized;
    this.scan = scan;
    this.setNight(this.night);
  }

  /** Loads the tiles nearest first, one at a time, so the square is usable early. */
  async loadTiles(onTile: (done: number, total: number) => void): Promise<void> {
    const ktx2 = new KTX2Loader().setTranscoderPath('/basis/').detectSupport(this.renderer);
    const loader = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
    // Only fragments outside the scan stay; the planes keep their positive side, in world space
    const outsideScan = [
      new THREE.Plane(new THREE.Vector3(1, 0, 0), -SCAN.x1),
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), SCAN.x0),
      new THREE.Plane(new THREE.Vector3(0, 0, -1), -SCAN.y1),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), SCAN.y0),
    ];
    this.addFill(outsideScan);
    for (const [i, name] of TILES.entries()) {
      const gltf = await loader.loadAsync(`/twin/${name}`);
      gltf.scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const m = o.material as THREE.MeshBasicMaterial;
        m.clippingPlanes = outsideScan;
        m.clipIntersection = true;
        this.tileMaterials.push(m);
      });
      this.tiles.add(gltf.scene);
      this.local.updateWorldMatrix(true, true);
      // Where each building meets the ground tells us the lie of the land around the scan
      gltf.scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const b = new THREE.Box3().setFromObject(o);
        this.bases.push([(b.min.x + b.max.x) / 2, -(b.min.z + b.max.z) / 2, b.min.y]);
      });
      this.setNight(this.night);
      onTile(i + 1, TILES.length);
    }
    ktx2.dispose();
  }

  /** Swaps the plain ground for the street map. Offline, the plain ground simply stays. */
  async loadStreets(): Promise<void> {
    try {
      const streets = await streetMap(this.groundPoints(), this.plain.position.z, this.fill);
      this.tiles.add(streets);
      this.ground.removeFromParent();
      this.ground = streets;
      this.showGround();
      this.setNight(this.night);
    } catch (e) {
      console.warn('No street map, keeping the plain ground:', e); // e.g. offline at the venue
    }
  }

  /** Swaps the street map for an aerial photo, which loads the first time it is asked for; null brings the map back. */
  async setAerial(source: PhotoSource | null): Promise<void> {
    this.aerial = source;
    if (source && !this.photos[source]) {
      const points = this.groundPoints();
      const outer = new THREE.MeshBasicMaterial({ clippingPlanes: this.fill.clippingPlanes, clipIntersection: true });
      const inner = new THREE.MeshBasicMaterial();
      // Google counts every tile, so the surroundings are coarser (zoom 16) and only the square is sharp (19)
      const photo = await Promise.all([
        aerialPhoto(source, PHOTO, 16, 60, (x, y) => heightAt(points, x, y, this.plain.position.z) - 0.3, outer),
        aerialPhoto(source, SCAN, 19, 120, (x, y) => streetZ(x, y) - 0.05, inner),
      ]);
      if (!this.photos[source]) {
        this.photos[source] = photo;
        this.tileMaterials.push(outer, inner);
        this.local.add(...photo);
        this.setNight(this.night);
      }
    }
    this.showGround();
  }

  /** Under the scan, the photo of the square sits a little lower, so it only fills the scan's holes. */
  showGround(): void {
    const photo = this.aerial && this.photos[this.aerial];
    this.ground.visible = !photo;
    for (const [, square] of Object.values(this.photos)) square.position.z = this.scan?.visible ? -1.5 : 0;
    for (const meshes of Object.values(this.photos)) for (const m of meshes) m.visible = meshes === photo;
  }

  private groundPoints(): GroundPoint[] {
    const inScan: GroundPoint[] = [];
    for (let x = SCAN.x0; x <= SCAN.x1; x += 35) for (let y = SCAN.y0; y <= SCAN.y1; y += 38) inScan.push([x, y, streetZ(x, y)]);
    const outside = this.bases.filter(([x, y]) => x < SCAN.x0 || x > SCAN.x1 || y < SCAN.y0 || y > SCAN.y1);
    return [...outside, ...inScan];
  }

  /** 0 = the colours as scanned, 1 = deep night. */
  setNight(v: number): void {
    this.night = v;
    const tint = new THREE.Color(1, 1, 1).lerp(new THREE.Color(0.16, 0.22, 0.38), v);
    const sky = DAY.clone().lerp(NIGHT, Math.min(1, v * 1.3));
    // The scan is tinted in display colours, so the tiles need the same tint converted to linear
    const linear = new THREE.Color().setRGB(tint.r, tint.g, tint.b, THREE.SRGBColorSpace);
    for (const m of this.tileMaterials) m.color.copy(linear);
    if (this.scan) this.scan.recolor = tint;
    (this.scene.background as THREE.Color).copy(sky);
    this.scene.fog!.color.copy(sky);
    // The street map is already dark, so it is brightened a little rather than tinted
    if (this.fill.map) this.fill.color.setScalar(3.2 - 1.6 * v);
    else this.fill.color.copy(sky).multiplyScalar(0.8);
  }

  private addFill(planes: THREE.Plane[]): void {
    // The tiles have no streets, so a plain ground goes under them until the street map exists
    this.fill.clippingPlanes = planes;
    this.fill.clipIntersection = true;
    this.plain.position.z = groundZ(1e6, 1e6) - 3;
    this.tiles.add(this.plain);
  }
}
