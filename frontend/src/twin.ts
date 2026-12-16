// The 3D view of Keskustori: the scan (Gaussian splat) in the middle, the city's building tiles around it.
import { SparkRenderer, SplatEdit, SplatEditRgbaBlendMode, SplatEditSdf, SplatEditSdfType, SplatMesh } from '@sparkjsdev/spark';
import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { aerialPhoto, type PhotoSource } from './aerial';
import { addBridges, bridgeMaterial } from './bridges';
import { busStation, SCANNED_STOP, stationMaterials } from './busstation';
import { groundZ } from './geo';
import { GROUND_CELLS, streetMap } from './streets';
import { insideBy, landZ, SCAN, underScan } from './terrain';

const TILES = ['keskustori_tile1.glb', 'keskustori_tile2.glb', 'keskustori_tile3.glb', 'keskustori_tile4.glb'];
const PHOTO = { x0: -1150, x1: 1150, y0: -1000, y1: 1300 }; // the same area as the street map
const EDGE_M = 20; // buildings closer than this to the edge of the scan come from the city's model
const NIGHT = new THREE.Color(0x070d1c);
const DAY = new THREE.Color(0x9fb4c8);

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
  private bridge: SplatMesh | null = null;

  private readonly tileMaterials: THREE.MeshBasicMaterial[] = [bridgeMaterial, ...stationMaterials];
  private readonly fill = new THREE.MeshBasicMaterial({ color: 0x0c1526 });
  private readonly streets = new THREE.MeshBasicMaterial();
  private readonly plain = new THREE.Mesh(new THREE.CircleGeometry(1800, 64), this.fill);
  private ground: THREE.Object3D = this.plain; // the plain ground, then the street map
  private readonly photos: Partial<Record<PhotoSource, THREE.Mesh[]>> = {}; // around the scan, then the square itself
  private aerial: PhotoSource | null = null;
  private readonly station = busStation();
  private readonly replaced = new SplatEdit({ rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY, softEdge: 0.5 });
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
    this.local.add(this.tiles, this.replaced);

    const target = this.world(20, 60, groundZ(20, 60));
    this.camera.position.copy(target).add(new THREE.Vector3(70, 110, 190));
    this.controls = new MapControls(this.camera, canvas);
    this.controls.target.copy(target);
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN,
    };
    this.controls.screenSpacePanning = false;
    this.controls.rotateSpeed = 0.72;
    this.controls.dampingFactor = 0.08;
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
    // The bridge by the dam is a file of its own, because it lies outside the box of the square
    this.bridge = new SplatMesh({ url: '/twin/bridge.spz' });
    scan.add(this.bridge);
    this.bridge.initialized.catch((e) => console.warn('No scan of the bridge: run node tools/bridge.mjs', e));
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
    this.tiles.add(this.station.roofs, this.station.paving);
    for (const { centre, half, turn } of SCANNED_STOP) this.hideScan(centre, half, turn);
    for (const [i, name] of TILES.entries()) {
      const gltf = await loader.loadAsync(`/twin/${name}`);
      this.tiles.add(gltf.scene);
      this.local.updateWorldMatrix(true, true);
      gltf.scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const m = o.material as THREE.MeshBasicMaterial;
        this.tileMaterials.push(m);
        // The scan replaces the buildings well inside it. Those at its edge stay whole: the scan saw only their
        // front, so it would leave them open at the back.
        const b = new THREE.Box3().setFromObject(o);
        o.visible = Math.min(insideBy(b.min.x, -b.max.z), insideBy(b.max.x, -b.min.z)) < EDGE_M;
        if (o.visible) this.hideScanAt(b);
      });
      this.setNight(this.night);
      onTile(i + 1, TILES.length);
    }
    ktx2.dispose();
  }

  /** Takes the scan's ragged copy of a building away, from 5 m above the street so that the street itself stays. */
  private hideScanAt(b: THREE.Box3): void {
    const [x0, x1] = [Math.max(b.min.x, SCAN.x0), Math.min(b.max.x, SCAN.x1)];
    const [y0, y1] = [Math.max(-b.max.z, SCAN.y0), Math.min(-b.min.z, SCAN.y1)];
    if (x0 >= x1 || y0 >= y1) return;
    const [x, y] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const [low, high] = [landZ(x, y) + 5, b.max.y + 15];
    this.hideScan([x, y, (low + high) / 2], [(x1 - x0) / 2 + 1, (y1 - y0) / 2 + 1, (high - low) / 2]);
  }

  /** Takes a box out of the scan: its middle, half its size and its turn. */
  private hideScan(centre: readonly [number, number, number], half: readonly [number, number, number], turn = 0): void {
    const box = new SplatEditSdf({ type: SplatEditSdfType.BOX, opacity: 0, color: new THREE.Color(1, 1, 1) });
    box.position.set(...centre);
    box.scale.set(...half);
    box.rotation.z = turn;
    this.replaced.add(box);
  }

  /** Without the city's buildings, the scan shows its own copies of them again. */
  showBuildings(on: boolean): void {
    this.tiles.visible = on;
    this.replaced.visible = on;
  }

  /** Swaps the plain ground for the street map. Offline, the plain ground simply stays. */
  async loadStreets(): Promise<void> {
    try {
      const streets = await streetMap(this.streets);
      addBridges(streets, GROUND_CELLS);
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
      const outer = new THREE.MeshBasicMaterial({ clippingPlanes: this.fill.clippingPlanes, clipIntersection: true });
      const inner = new THREE.MeshBasicMaterial();
      // Google counts every tile, so the surroundings are coarser (zoom 16) and only the square is sharp (19)
      const photo = await Promise.all([
        aerialPhoto(source, PHOTO, 16, GROUND_CELLS, (x, y) => landZ(x, y) - 0.05 - underScan(x, y), outer),
        aerialPhoto(source, SCAN, 19, 240, (x, y) => landZ(x, y) - 0.05, inner),
      ]);
      if (!this.photos[source]) {
        addBridges(photo[0], GROUND_CELLS);
        this.photos[source] = photo;
        this.tileMaterials.push(outer, inner);
        this.local.add(...photo);
        this.setNight(this.night);
      }
    }
    this.showGround();
  }

  /**
   * Under the scan, the ground sinks a little, so it only fills the scan's holes. Where the scan ends, it stays level
   * with the ground around it.
   */
  showGround(): void {
    const photo = this.aerial && this.photos[this.aerial];
    for (const mesh of [this.ground, ...Object.values(this.photos).map(([, square]) => square)]) {
      if (!(mesh instanceof THREE.Mesh) || mesh === this.plain) continue;
      const pos = mesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const [x, y] = [pos.getX(i), pos.getY(i)];
        if (insideBy(x, y) >= 0) pos.setZ(i, landZ(x, y) - 0.05 - (this.scan?.visible ? underScan(x, y) : 0));
      }
      pos.needsUpdate = true;
    }
    this.ground.visible = !photo;
    this.station.paving.visible = !!photo && this.aerial !== 'city';
    for (const meshes of Object.values(this.photos)) for (const m of meshes) m.visible = meshes === photo;
  }

  /** 0 = the colours as scanned, 1 = deep night. */
  setNight(v: number): void {
    this.night = v;
    const tint = new THREE.Color(1, 1, 1).lerp(new THREE.Color(0.16, 0.22, 0.38), v);
    const sky = DAY.clone().lerp(NIGHT, Math.min(1, v * 1.3));
    // The scan is tinted in display colours, so the tiles need the same tint converted to linear
    const linear = new THREE.Color().setRGB(tint.r, tint.g, tint.b, THREE.SRGBColorSpace);
    for (const m of this.tileMaterials) m.color.copy(linear);
    for (const s of [this.scan, this.bridge]) if (s) s.recolor = tint;
    (this.scene.background as THREE.Color).copy(sky);
    this.scene.fog!.color.copy(sky);
    // The street map is already dark, so it is brightened a little rather than tinted
    this.streets.color.setScalar(3.2 - 1.6 * v);
    this.fill.color.copy(sky).multiplyScalar(0.8);
  }

  private addFill(planes: THREE.Plane[]): void {
    // The tiles have no streets, so a plain ground goes under them until the street map exists
    this.fill.clippingPlanes = planes;
    this.fill.clipIntersection = true;
    this.plain.position.z = groundZ(1e6, 1e6) - 3;
    this.tiles.add(this.plain);
  }
}
