import { categoryGroup } from './color.js';
import { createLucideIcon, type IconName } from './lucide.js';

export const UNCATEGORISED_ICON = 'circle-help' as const satisfies IconName;
export const FALLBACK_ICON = 'circle-dollar-sign' as const satisfies IconName;

/** One Lucide icon per top-level group. Keys match GROUP_COLORS. */
export const GROUP_ICONS: Record<string, IconName> = {
  'Admin/bank-fees': 'landmark',
  Backups: 'cloud',
  Education: 'book-open',
  Exclude: 'ban',
  Food: 'utensils',
  'Gifts/Donations': 'gift',
  Health: 'heart-pulse',
  Hobbies: 'headphones',
  Home: 'house',
  Income: 'wallet',
  Pension: 'piggy-bank',
  Recreation: 'party-popper',
  'Security/Safety': 'shield',
  Shopping: 'shopping-bag',
  Telecommunication: 'smartphone',
  Transport: 'train-front',
  Traveling: 'plane',
  'Wellness/Beauty': 'sparkles',
  Work: 'laptop'
};

/** Exact leaf id, then group id. Group keys may contain a slash. */
export const CATEGORY_ICONS: Record<string, IconName> = {
  ...GROUP_ICONS,
  'Exclude/Self-transfer': 'arrow-left-right',
  'Exclude/Ignore': 'eye-off',
  'Exclude/Paid-for-someone': 'hand-coins',
  'Food/Groceries': 'shopping-basket',
  'Food/Restaurants': 'utensils',

  'Home/Rent': 'key-round',
  'Home/Electricity': 'zap',
  'Home/Internet': 'wifi',
  'Home/Cleaning-service': 'sparkles',

  'Transport/Bus/trains': 'train-front',
  'Transport/SBB-tickets': 'train-front',
  'Transport/SBB-travelcard': 'train-front',
  'Transport/Uber/scooter/Taxi': 'car-taxi-front',
  'Transport/Parking': 'square-parking',
  'Transport/Rental': 'car',
  'Transport/Speed-ticket-fines': 'siren',

  'Traveling/Flights/Tickets': 'plane',
  'Traveling/Accommodation': 'bed-double',
  'Traveling/Car-rental/gas': 'car',

  'Health/Gym': 'dumbbell',
  'Health/Medicine': 'pill',
  'Health/Teeth-care': 'smile',
  'Health/Insurance': 'shield-plus',
  'Health/Downdog-Yoga': 'flower-2',
  'Health/Headspace': 'flower-2',

  'Shopping/Clothes': 'shirt',
  'Shopping/Pokemon': 'pokeball',

  'Education/AI-Tools': 'bot',
  'Education/Courses': 'graduation-cap',
  'Education/Udemy': 'graduation-cap',
  'Education/Duolingo': 'languages',
  'Education/German': 'languages',
  'Education/Vocaduo': 'languages',

  'Hobbies/Music': 'headphones',
  'Hobbies/Spotify': 'headphones',
  'Hobbies/SoundCloud': 'headphones',
  'Hobbies/Beatport': 'headphones',
  'Hobbies/Gaming': 'gamepad-2',
  'Hobbies/Domains': 'globe',
  'Hobbies/Sports': 'trophy',

  'Recreation/Treats': 'party-popper',
  'Recreation/Alcohol': 'wine',
  'Recreation/Cinema': 'clapperboard',
  'Recreation/Clubbing/Concert': 'ticket',
  'Recreation/Festival-tix': 'ticket',
  'Recreation/Streaming': 'tv',
  'Recreation/Wedding': 'gem',
  'Recreation/Exhibitions': 'landmark',
  'Recreation/Pharmacy': 'pill',

  'Gifts/Donations/Sent-to-mom': 'hand-heart',
  'Gifts/Donations/Sent-to-grandma': 'hand-heart',
  'Gifts/Donations/Donations': 'heart-handshake',
  'Gifts/Donations/Verein': 'heart-handshake',
  'Gifts/Donations/Crypto-gifts': 'bitcoin',

  'Security/Safety/ZKB-safe-deposit-box': 'vault',
  'Security/Safety/BCN-safe-deposit-box': 'vault',
  'Security/Safety/Password-manager': 'key-round',
  'Security/Safety/VPN': 'lock',
  'Security/Safety/Hausratversicherung': 'umbrella',
  'Security/Safety/Legal-insurance': 'umbrella',
  'Security/Safety/Privatpflichtversicherung': 'umbrella',

  'Wellness/Beauty/Haircut': 'scissors',
  'Wellness/Beauty/Spa': 'bath'
};

export function resolveGroupIcon(id: string | null | undefined): IconName {
  if (!id || id === 'uncategorised') return UNCATEGORISED_ICON;
  const group = categoryGroup(id);
  return GROUP_ICONS[group] ?? FALLBACK_ICON;
}

export function resolveCategoryIcon(id: string | null | undefined): IconName {
  if (!id || id === 'uncategorised') return UNCATEGORISED_ICON;
  const exact = CATEGORY_ICONS[id];
  if (exact) return exact;
  const slash = id.lastIndexOf('/');
  if (slash > 0) {
    const parent = CATEGORY_ICONS[id.slice(0, slash)] ?? GROUP_ICONS[categoryGroup(id)];
    if (parent) return parent;
  }
  return FALLBACK_ICON;
}

export function categoryIconSvg(id: string | null | undefined): SVGSVGElement {
  return createLucideIcon(resolveCategoryIcon(id));
}

export function groupIconSvg(id: string | null | undefined): SVGSVGElement {
  return createLucideIcon(resolveGroupIcon(id));
}
