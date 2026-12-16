// Ice above the "Coming up" panel, whether or not the forecast is shown, at two levels. Local (our refreeze rule, or
// real ice at the road station): the amber banner. Regional (FMI's region-wide pedestrian warning, or a wet salted
// road below zero): one quiet grey line. Each says how old its sources are; one not read in time says "unknown".
import { getIce, type IceBanner, type IceReason } from './api';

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

const sentences = (reasons: IceReason[]) => `${reasons.map((r) => r.text).join('. ')}.`;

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
      this.banner = null; // no backend: nothing shown rather than something old
    }
    this.render();
  }

  private render(): void {
    const b = this.banner;
    const local = b?.reasons.filter((r) => r.level === 'local') ?? [];
    const regional = b?.reasons.filter((r) => r.level === 'regional') ?? [];
    const sources = b
      ? `${b.sources.map((s) => `${SHORT[s.name] ?? s.name}: ${s.state === 'unknown' ? 'unknown' : age(s.fetched_at, this.now)}`).join(' · ')}. ${b.note}.`
      : '';
    $('ice').hidden = local.length === 0;
    $('ice-line').textContent = local.length ? `Ice: ${sentences(local)}` : '';
    $('ice-sources').textContent = local.length ? sources : '';
    // Under a local banner the regional reasons stay a grey line too; the sources are already in the banner
    $('ice-notice').hidden = regional.length === 0;
    $('ice-notice-line').textContent = regional.length ? `Regional notice: ${sentences(regional)}` : '';
    $('ice-notice-more').hidden = local.length > 0;
    $('ice-notice-sources').textContent = local.length ? '' : sources;
  }
}
