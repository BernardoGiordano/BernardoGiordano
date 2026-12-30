/** An avatar as the home page draws it, one pixel a cell. See api/app/pixels.py. */
export interface PortraitPixels {
  /** The address of its brightness map: `{ w, h, dark, light }`, one character a cell. */
  map: string;
  /** The same picture as an image, per theme. */
  dark: string;
  light: string;
  columns: number;
  rows: number;
}

/** A cover that breaks into pixels along one side, and its size in cells. */
export interface CoverPixels {
  url: string;
  /** The address of the frames between the broken cover and the whole one. */
  mask: string;
  frames: number;
  columns: number;
  rows: number;
  /** The cells beside the picture that its pixels spill into. */
  spill: number;
  /** The colour a logo is padded with to fill its box, or '' for a picture that is cropped. */
  ground: string;
}

export interface Profile {
  name: string;
  headline: string;
  bio: string;
  location: string;
  current: string;
  now: string;
  available: string;
  avatarUrl: string;
  /** The `srcset` for `avatarUrl`, or '' where the picture has one variant only. */
  avatarSrcset: string;
  /** `avatarUrl` as a link preview can decode it, or '' without an avatar. */
  avatarShareUrl: string;
  /** Null without an avatar, or for one this site did not store. */
  avatarPixels: PortraitPixels | null;
}

export interface SiteLink {
  id: number;
  kind: string;
  label: string;
  url: string;
  position: number;
}

/**
 * The two numbers over the project list, summed by the backend over every non-fork
 * repository the accounts in GITHUB_OWNERS own — not over the project list —
 * with a registry's count standing in for GitHub's wherever a project declares
 * a package.
 */
export interface SiteTotals {
  stars: number;
  downloads: number;
  repos: number;
  refreshedAt: string | null;
}

export interface ProjectStats {
  stars: number | null;
  forks: number | null;
  downloads: number | null;
  lastReleaseAt: string | null;
  lastReleaseTag: string | null;
  firstCommitAt: string | null;
  language: string | null;
  license: string | null;
  refreshedAt: string | null;
}

/**
 * A registry's own count for a project, where GitHub is not where the downloads
 * happen. npm's figure is every install the registry will still answer for and
 * not strictly all-time; Docker Hub's `pull_count` is; Homebrew's is installs
 * over the last 365 days.
 */
export interface PackageStats {
  registry: string;
  name: string;
  downloads: number | null;
  url: string;
  refreshedAt: string | null;
}

export interface Project {
  id: number;
  name: string;
  description: string;
  url: string;
  repo: string;
  kind: string;
  role: string;
  status: string;
  openSource: boolean;
  featured: boolean;
  platforms: readonly string[];
  tech: readonly string[];
  downloadsOverride: number | null;
  packageRegistry: string;
  packageName: string;
  position: number;
  stats: ProjectStats | null;
  packageStats: PackageStats | null;
}

export interface ArtWork {
  id: number;
  title: string;
  subtitle: string;
  description: string;
  kind: string;
  label: string;
  releasedOn: string;
  formats: readonly string[];
  coverUrl: string;
  coverSrcset: string;
  /** Null without a cover, or for one this site did not store. */
  coverPixels: CoverPixels | null;
  bandcampAlbumId: string;
  catalogNumber: string;
  links: readonly { label: string; url: string }[];
  tracks: readonly { position: number; title: string; duration: string }[];
  position: number;
}

export interface CvItem {
  id: number;
  title: string;
  subtitle: string;
  detail: string;
  period: string;
  position: number;
}

export interface CvSection {
  id: number;
  title: string;
  kind: string;
  position: number;
  items: readonly CvItem[];
}

/** One language of a post, with what a link to it needs. */
export interface PostVersion {
  language: string;
  slug: string;
  title: string;
  summary: string;
  readingMinutes: number;
  /** True for a translation of a draft as well, whatever its own flag says. */
  draft: boolean;
}

export interface PostSummary {
  id: number;
  slug: string;
  title: string;
  summary: string;
  publishedOn: string;
  tags: readonly string[];
  coverUrl: string;
  coverSrcset: string;
  /** Null without a cover, or for one this site did not store. */
  coverPixels: CoverPixels | null;
  readingMinutes: number;
  language: string;
  draft: boolean;
  /** How many times the post has been opened in any language, counted per reader per window. */
  views: number;
  /** Every language of the post, the original first. Read it through `versionsOf`. */
  versions?: readonly PostVersion[];
}

export interface Post extends PostSummary {
  body: string;
  /** `coverUrl` as a link preview can decode it, or '' without a cover. */
  coverShareUrl: string;
}

/** What a translation says for itself. The rest is the post's own. */
export type PostTranslation = Pick<Post, 'slug' | 'title' | 'summary' | 'body' | 'draft'>;

/** One page of the blog list, and every tag the filter offers. */
export interface PostList {
  rows: readonly PostSummary[];
  total: number;
  tags: readonly string[];
}
