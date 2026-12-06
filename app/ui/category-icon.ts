import { createLucideIcon, type IconName } from './lucide.js';

export const UNCATEGORISED_ICON = 'circle-help' as const satisfies IconName;
export const FALLBACK_ICON = 'circle-dollar-sign' as const satisfies IconName;

/** Exact category id, then group id. Group keys may contain a slash. */
export const CATEGORY_ICONS: Record<string, IconName> = {
  Food: 'utensils',
  'Food/Groceries': 'shopping-basket',
  'Food/Restaurants': 'utensils',

  Home: 'house',
  'Home/Rent': 'key-round',
  'Home/Electricity': 'zap',
  'Home/Internet': 'wifi',
  'Home/Cleaning-service': 'sparkles',

  Transport: 'train-front',
  'Transport/Bus/trains': 'train-front',
  'Transport/SBB-tickets': 'train-front',
  'Transport/SBB-travelcard': 'train-front',
  'Transport/Uber/scooter/Taxi': 'car-taxi-front',
  'Transport/Parking': 'square-parking',
  'Transport/Rental': 'car',
  'Transport/Speed-ticket-fines': 'siren',

  Traveling: 'plane',
  'Traveling/Flights/Tickets': 'plane',
  'Traveling/Accommodation': 'bed-double',
  'Traveling/Car-rental/gas': 'car',

  Health: 'heart-pulse',
  'Health/Gym': 'dumbbell',
  'Health/Medicine': 'pill',
  'Health/Teeth-care': 'smile',
  'Health/Insurance': 'shield-plus',
  'Health/Downdog-Yoga': 'flower-2',
  'Health/Headspace': 'flower-2',

  Shopping: 'shopping-bag',
  'Shopping/Clothes': 'shirt',
  'Shopping/Pokemon': 'pokeball',

  Education: 'book-open',
  'Education/AI-Tools': 'bot',
  'Education/Courses': 'graduation-cap',
  'Education/Udemy': 'graduation-cap',
  'Education/Duolingo': 'languages',
  'Education/German': 'languages',
  'Education/Vocaduo': 'languages',

  Hobbies: 'headphones',
  'Hobbies/Music': 'headphones',
  'Hobbies/Spotify': 'headphones',
  'Hobbies/SoundCloud': 'headphones',
  'Hobbies/Beatport': 'headphones',
  'Hobbies/Gaming': 'gamepad-2',
  'Hobbies/Domains': 'globe',
  'Hobbies/Sports': 'trophy',

  Recreation: 'party-popper',
  'Recreation/Treats': 'party-popper',
  'Recreation/Alcohol': 'wine',
  'Recreation/Cinema': 'clapperboard',
  'Recreation/Clubbing/Concert': 'ticket',
  'Recreation/Festival-tix': 'ticket',
  'Recreation/Streaming': 'tv',
  'Recreation/Wedding': 'gem',
  'Recreation/Exhibitions': 'landmark',
  'Recreation/Pharmacy': 'pill',

  'Gifts/Donations': 'gift',
  'Gifts/Donations/Sent-to-mom': 'hand-heart',
  'Gifts/Donations/Sent-to-grandma': 'hand-heart',
  'Gifts/Donations/Donations': 'heart-handshake',
  'Gifts/Donations/Verein': 'heart-handshake',
  'Gifts/Donations/Crypto-gifts': 'bitcoin',

  'Security/Safety': 'shield',
  'Security/Safety/ZKB-safe-deposit-box': 'vault',
  'Security/Safety/BCN-safe-deposit-box': 'vault',
  'Security/Safety/Password-manager': 'key-round',
  'Security/Safety/VPN': 'lock',
  'Security/Safety/Hausratversicherung': 'umbrella',
  'Security/Safety/Legal-insurance': 'umbrella',
  'Security/Safety/Privatpflichtversicherung': 'umbrella',

  Telecommunication: 'smartphone',
  'Admin/bank-fees': 'landmark',
  Backups: 'cloud',
  Pension: 'piggy-bank',

  'Wellness/Beauty': 'sparkles',
  'Wellness/Beauty/Haircut': 'scissors',
  'Wellness/Beauty/Spa': 'bath',

  Work: 'laptop'
};

export function resolveCategoryIcon(id: string | null | undefined): IconName {
  if (!id || id === 'uncategorised') return UNCATEGORISED_ICON;
  const exact = CATEGORY_ICONS[id];
  if (exact) return exact;
  const slash = id.lastIndexOf('/');
  if (slash > 0) {
    const group = CATEGORY_ICONS[id.slice(0, slash)];
    if (group) return group;
  }
  return FALLBACK_ICON;
}

export function categoryIconSvg(id: string | null | undefined): SVGSVGElement {
  return createLucideIcon(resolveCategoryIcon(id));
}
