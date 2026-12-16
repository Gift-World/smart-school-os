import type { PublicSchool } from '../admissions/PublicShell';

export interface SchoolPageData {
  published: boolean;
  school: PublicSchool & { region: string | null; sections: string[]; dayBoarding: 'day' | 'boarding' | 'both' | null; ownership: 'public' | 'private' | 'faith' | 'community' | null; learnerMix: 'mixed' | 'boys' | 'girls' | null; website: string | null };
  page: {
    about: string | null; mission: string | null; vision: string | null; postalAddress: string | null; mapUrl: string | null; whatsapp: string | null;
    otherPhones: string[]; clubs: string[]; socials: Record<string, string>; feeLinks: { title: string; url: string }[]; showTerms: boolean;
  };
  photos: { id: string; url: string; caption: string | null }[];
  terms: { name: string; startsOn: string; endsOn: string }[];
  events: { title: string; startsOn: string; endsOn: string; startsAt: string | null; location: string | null }[];
  news: { title: string; body: string; publishedAt: string }[];
  apply: { open: boolean; year: number | null; closesOn: string | null };
}

export interface WebsiteState {
  available: boolean;
  website: string | null;
  slug: string;
  origin: string;
  readsLeft?: number;
  applyOpen?: boolean;
  news?: { id: string; title: string; body: string; publishedAt: string; audience: string[]; isPublic: boolean }[];
  events?: { id: string; title: string; startsOn: string; endsOn: string; audience: string; isPublic: boolean }[];
  preview?: SchoolPageData;
}

export interface Suggestion {
  field: string;
  label: string;
  value: any;
  from: string;
  confidence: 'high' | 'medium' | 'low';
  setup?: boolean;
  ai?: boolean;
  current?: unknown;
  same?: boolean;
}
export interface Reading {
  url: string;
  pages: string[];
  suggestions: Suggestion[];
  staffNames: number;
  svgLogo: boolean;
  ai: boolean;
}

export interface Opportunities {
  needs: { id: string; title: string; summary: string; kind: string; needed: number; unit: string | null; pledged: number; received: number; deadline: string | null; url: string }[];
  jobs: { id: string; title: string; kind: string; type: string; deadline: string | null; url: string }[];
  offers: { id: string; title: string; summary?: string | null; deadline?: string | null; url?: string }[];
}
