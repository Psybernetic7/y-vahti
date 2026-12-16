// The ice banner above the "Coming up" panel: one line while the paving may be icy, whether or not the
// forecast is shown, with how old each source is. A source the backend could not read in time says "unknown".
import { getIce, type IceBanner, type IceSource } from './api';

const RELOAD_MS = 5 * 60 * 1000;
const $ = (id: string) => document.getElementById(id)!;
const SHORT: Record<string, string> = {
  'FMI pedestrian warning': 'FMI warnings',
  'Road surface, Rautaharkko': 'Road station',
};

/** "5 min ago", "2 h ago", from the engine clock so a sped-up demo reads the same as the backend. */
function age(iso: string | null, now: number): string {
  if (!iso) return 'never read';
  const min = Math.max(Math.round((now - Date.parse(iso)) / 60000), 0);
  return min < 90 ? `${min} min ago` : `${Math.round(min / 60)} h ago`;
}

function road(source: IceSource, now: number): string | null {
  const surface = source.values.surface_c;
  if (source.state === 'unknown' || typeof surface !== 'number') return null;
  return `Road surface at Rautaharkko ${surface.toFixed(1).replace('-', '−')} °C, ${age(source.fetched_at, now)}`;
}

export class Ice {
  private banner: IceBanner | null = null;
  private now = Date.now();

  constructor() {
    void this.load();
    setInterval(() => void this.load(), RELOAD_MS);
  }

  /** The engine clock from the LiveState, for the sources' ages. */
  setNow(timestamp: string): void {
    this.now = Date.parse(timestamp);
  }

  /** Ask again, for when the weather mode or the scenario has changed: at once, and again once the live
   * sources have had time to answer, since the backend reads them in the background. */
  reload(): void {
    void this.load();
    setTimeout(() => void this.load(), 20_000);
  }

  private async load(): Promise<void> {
    try {
      this.banner = await getIce();
    } catch {
      this.banner = null; // no backend: no banner rather than an old one
    }
    this.render();
  }

  private render(): void {
    const b = this.banner;
    $('ice').hidden = !b?.active;
    if (!b?.active) return;
    const roadLine = b.sources.map((s) => road(s, this.now)).find((line) => line !== null);
    const reasons = b.reasons.filter((r) => !roadLine || !r.includes('Rautaharkko'));
    $('ice-line').textContent = `Ice: ${[...reasons, ...(roadLine ? [roadLine] : [])].join('. ')}.`;
    const ages = b.sources.map((s) => `${SHORT[s.name] ?? s.name}: ${s.state === 'unknown' ? 'unknown' : age(s.fetched_at, this.now)}`);
    $('ice-sources').textContent = `${ages.join(' · ')}. ${b.note}.`;
  }
}
