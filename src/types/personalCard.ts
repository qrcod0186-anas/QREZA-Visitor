export type PersonalCardPageStatus =
  | 'loading'
  | 'valid'
  | 'invalid_or_not_found'
  | 'inactive_or_suspended'
  | 'unsupported_service'
  | 'no_public_data'
  | 'timeout'
  | 'backend_unavailable'
  | 'server_unavailable';

export interface PersonalPhoneEntry {
  number: string;
  label: string | null;
  telHref: string;
}

export interface PersonalAdditionalLink {
  label: string;
  url: string;
}

export type PersonalWeekdayKey =
  | 'sunday'
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday';

export interface PersonalWorkingHourEntry {
  day: string;
  dayKey: PersonalWeekdayKey | null;
  hours: string;
  open: string | null;
  close: string | null;
  isClosed: boolean;
}

export interface PersonalCardVisibilityMap {
  honorific?: boolean;
  full_name?: boolean;
  job_title?: boolean;
  bio?: boolean;
  profile_photo_url?: boolean;
  office_name?: boolean;
  work_address?: boolean;
  google_maps_url?: boolean;
  whatsapp_url?: boolean;
  linkedin_url?: boolean;
  instagram_url?: boolean;
  x_url?: boolean;
  email?: boolean;
  website_url?: boolean;
  additional_links?: boolean;
  phone_numbers?: boolean;
  working_hours?: boolean;
}

export interface PersonalCardPublicProfile {
  honorific: string | null;
  fullName: string | null;
  jobTitle: string | null;
  bio: string | null;
  profilePhotoUrl: string | null;
  officeName: string | null;
  workAddress: string | null;
  googleMapsUrl: string | null;
  whatsappUrl: string | null;
  linkedinUrl: string | null;
  instagramUrl: string | null;
  xUrl: string | null;
  email: string | null;
  websiteUrl: string | null;
  additionalLinks: PersonalAdditionalLink[];
  phoneNumbers: PersonalPhoneEntry[];
  workingHours: PersonalWorkingHourEntry[];
}

export interface PersonalCardPublicResponse {
  status: Exclude<PersonalCardPageStatus, 'loading'>;
  service?: 'personal';
  profile?: PersonalCardPublicProfile;
}
