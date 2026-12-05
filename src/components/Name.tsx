import { useTranslation } from 'react-i18next';

export interface PersonName {
  script: 'latin' | 'arabic' | 'tifinagh';
  given_name: string;
  family_name: string | null;
}
export interface PersonCard {
  id: string;
  names: PersonName[];
}

const SCRIPT_BY_LANG = { tmh: 'tifinagh', ar: 'arabic', fr: 'latin' } as const;

/** Nom dans l'écriture de la langue courante (sinon le premier disponible), isolé du bidi par <bdi>. */
export default function Name({ person }: { person: Pick<PersonCard, 'names'> }) {
  const { i18n } = useTranslation();
  const wanted = SCRIPT_BY_LANG[i18n.language as keyof typeof SCRIPT_BY_LANG] ?? 'latin';
  const n = person.names.find((x) => x.script === wanted) ?? person.names[0];
  if (!n) return null;
  const text = [n.given_name, n.family_name].filter(Boolean).join(' ');
  return (
    <bdi lang={n.script === 'tifinagh' ? 'tmh' : n.script === 'arabic' ? 'ar' : 'fr'} className={`name name-${n.script}`}>
      {text}
    </bdi>
  );
}
