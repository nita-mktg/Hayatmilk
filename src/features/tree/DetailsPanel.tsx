import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import Name from '../../components/Name';
import type { PersonCard } from '../../lib/tree/types';

/** Fiche d'une personne : seuls les champs visibles (non null) sont affichés. */
export default function DetailsPanel({ person, onClose }: { person: PersonCard; onClose: () => void }) {
  const { t } = useTranslation();
  const fields: [string, string | number | null][] = [
    ['tree.birthYear', person.birth_year],
    ['tree.birthDate', person.birth_date],
    ['tree.city', person.city],
    ['tree.country', person.country],
    ['tree.phone', person.phone],
  ];
  return (
    <aside className="tree-details" role="dialog" aria-label={t('tree.details')}>
      <button type="button" className="tree-details-close" onClick={onClose}>
        {t('tree.close')}
      </button>
      <h2>
        {person.names.map((n, i) => (
          <div key={i}>
            <Name person={{ names: [n] }} />
          </div>
        ))}
      </h2>
      {(person.is_deceased || person.is_placeholder) && (
        <p className="actions">
          {person.is_deceased && <span className="chip">{t('tree.deceased')}</span>}
          {person.is_placeholder && <span className="chip warn">{t('tree.toComplete')}</span>}
        </p>
      )}
      <dl>
        {fields
          .filter(([, v]) => v !== null && v !== '')
          .map(([k, v]) => (
            <div key={k}>
              <dt>{t(k)}</dt>
              <dd>
                <bdi>{v}</bdi>
              </dd>
            </div>
          ))}
      </dl>
      <Link className="btn" to={`/kinship/${person.id}`}>
        {t('tree.kinshipLink')}
      </Link>
    </aside>
  );
}
