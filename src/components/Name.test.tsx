import { afterEach, expect, test } from 'vitest';
import { render } from '@testing-library/react';
import { setLanguage } from '../i18n';
import Name from './Name';

const person = {
  names: [
    { script: 'latin' as const, given_name: 'Aïcha', family_name: 'Ag Mohamed' },
    { script: 'arabic' as const, given_name: 'عائشة', family_name: null },
    { script: 'tifinagh' as const, given_name: 'ⴰⵢⵛⴰ', family_name: null },
  ],
};

afterEach(() => setLanguage('fr'));

test('<Name> choisit l’écriture tifinagh en tmh et l’isole dans <bdi>', () => {
  setLanguage('tmh');
  const { container } = render(<Name person={person} />);
  const bdi = container.querySelector('bdi');
  expect(bdi?.textContent).toBe('ⴰⵢⵛⴰ');
});

test('<Name> choisit l’arabe en ar et le latin en fr', () => {
  setLanguage('ar');
  const a = render(<Name person={person} />);
  expect(a.container.querySelector('bdi')?.textContent).toBe('عائشة');
  a.unmount();
  setLanguage('fr');
  const b = render(<Name person={person} />);
  expect(b.container.querySelector('bdi')?.textContent).toBe('Aïcha Ag Mohamed');
});

test('<Name> retombe sur le premier nom disponible', () => {
  setLanguage('tmh');
  const { container } = render(<Name person={{ names: [person.names[0]] }} />);
  expect(container.querySelector('bdi')?.textContent).toBe('Aïcha Ag Mohamed');
});
