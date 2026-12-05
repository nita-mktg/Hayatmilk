export type LinkStatus = 'confirmed' | 'declared' | 'disputed';

export interface PersonNameRow {
  script: 'latin' | 'arabic' | 'tifinagh';
  given_name: string;
  family_name: string | null;
}

/** Ligne person_card ; les champs masqués par le serveur valent null. */
export interface PersonCard {
  id: string;
  sex: 'male' | 'female' | null;
  names: PersonNameRow[];
  is_deceased: boolean;
  is_placeholder: boolean;
  photo_path: string | null;
  birth_year: number | null;
  phone: string | null;
  birth_date: string | null;
  city: string | null;
  country: string | null;
  extra_photos: string[] | null;
}

export interface TreeLink {
  id: string;
  kind: 'parent_of' | 'spouse_of';
  /** Parent, ou plus petit identifiant pour un lien de conjoints. */
  from_person: string;
  to_person: string;
  status: LinkStatus;
}

export interface TreeWindow {
  persons: PersonCard[];
  links: TreeLink[];
}
