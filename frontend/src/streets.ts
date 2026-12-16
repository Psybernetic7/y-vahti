// The street map under the city tiles. MapLibre draws OpenStreetMap data once, off screen, and the
// picture becomes the ground. That keeps the camera free to go down to street level, which a
// MapLibre-hosted scene would not allow.
import * as maplibre from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import * as THREE from 'three';
import { toLonLat } from './geo';
import { landZ } from './terrain';

maplibre.setWorkerUrl(workerUrl);

const STYLE = 'https://tiles.openfreemap.org/styles/dark';
const CENTRE: [number, number] = [0, 150]; // middle of the four tiles, scan-local metres
const SIZE_M = 2300;
const SIZE_PX = 2048;
export const GROUND_CELLS = 460; // along each side, 5 m each

export async function streetMap(material: THREE.MeshBasicMaterial): Promise<THREE.Mesh> {
  const box = document.createElement('div');
  box.style.cssText = `position:fixed;left:-99999px;top:0;width:${SIZE_PX}px;height:${SIZE_PX}px`;
  document.body.append(box);
  const [lon, lat] = toLonLat(CENTRE);
  const metresPerPixel = SIZE_M / SIZE_PX;
  const map = new maplibre.Map({
    container: box,
    style: STYLE,
    center: [lon, lat],
    zoom: Math.log2((78271.517 * Math.cos((lat * Math.PI) / 180)) / metresPerPixel),
    pixelRatio: 2,
    interactive: false,
    attributionControl: false, // shown in the viewer's own panel instead
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true },
  });
  try {
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(new Error('the street map took too long')), 30_000);
      map.once('load', () => {
        // Place names and icons lying on the ground are noise; street names help
        for (const l of map.getStyle().layers)
          if (l.type === 'symbol' && !/highway|road|street/.test(l.id)) map.setLayoutProperty(l.id, 'visibility', 'none');
        map.once('idle', () => {
          clearTimeout(timer);
          ok();
        });
      });
    });

    const geometry = new THREE.PlaneGeometry(SIZE_M, SIZE_M, GROUND_CELLS, GROUND_CELLS);
    geometry.translate(CENTRE[0], CENTRE[1], 0);
    const pos = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const p = map.project(toLonLat([x, y]));
      uv.setXY(i, p.x / SIZE_PX, 1 - p.y / SIZE_PX);
      pos.setZ(i, landZ(x, y) - 0.05);
    }
    geometry.computeBoundingSphere();

    const copy = document.createElement('canvas');
    copy.width = copy.height = SIZE_PX * 2;
    copy.getContext('2d')!.drawImage(map.getCanvas(), 0, 0, copy.width, copy.height);
    const texture = new THREE.CanvasTexture(copy);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    material.map = texture;
    material.needsUpdate = true;
    return new THREE.Mesh(geometry, material);
  } finally {
    map.remove();
    box.remove();
  }
}
