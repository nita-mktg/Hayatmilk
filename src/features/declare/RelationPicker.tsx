import { useTranslation } from 'react-i18next';
import { RELATION_CODES, type RelationCode } from '../../lib/relations/catalog';

/** Liste des relations du catalogue, libellés traduits. */
export default function RelationPicker({ onPick }: { onPick: (code: RelationCode) => void }) {
  const { t } = useTranslation();
  return (
    <fieldset className="relation-picker">
      <legend>{t('declare.chooseRelation')}</legend>
      {RELATION_CODES.map((code) => (
        <button key={code} type="button" onClick={() => onPick(code)}>
          {t(`relation.${code}`)}
        </button>
      ))}
    </fieldset>
  );
}
