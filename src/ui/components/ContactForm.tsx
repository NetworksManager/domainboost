/** Who the domain is registered to. Filled in once, then kept sealed in this browser. */
import { useMemo } from 'react';
import { EMPTY_CONTACT, NEEDS_STATE, needsPostcode, plain, type Contact, type ContactField, type FieldError } from '../../core/contact';
import { COUNTRIES, countryOf } from '../../core/countries';
import { Field } from './ui';

interface Props {
  value: Contact;
  onChange: (c: Contact) => void;
  errors: FieldError[];
}

export function ContactForm({ value, onChange, errors }: Props) {
  const error = (f: ContactField) => errors.find((e) => e.field === f)?.message ?? null;
  const country = countryOf(value.country);
  // Places people are likely to be in come first: their own, by the browser's language.
  const home = useMemo(() => {
    const code = navigator.language.split('-')[1]?.toUpperCase();
    return code && countryOf(code) ? code : null;
  }, []);

  const field = (f: ContactField, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <Field label={label} error={error(f)} hint={hint}>
      <input
        className="input"
        value={value[f]}
        aria-invalid={!!error(f) || undefined}
        onChange={(e) => onChange({ ...value, [f]: e.target.value })}
        // Registries take plain letters only. Show at once what will be written down.
        onBlur={(e) => f !== 'phone' && plain(e.target.value) !== e.target.value && onChange({ ...value, [f]: plain(e.target.value) })}
        {...props}
      />
    </Field>
  );

  return (
    <div className="stack">
      {field('name', 'Full name', { autoComplete: 'name' })}
      {field('organisation', 'Organization', { autoComplete: 'organization', placeholder: 'Optional' }, 'If you fill this in, the organization is the owner on record.')}
      <Field label="Country" error={error('country')}>
        <select className="input" value={value.country} aria-invalid={!!error('country') || undefined} autoComplete="country" onChange={(e) => onChange({ ...value, country: e.target.value })}>
          <option value="">Choose</option>
          {home && <option value={home}>{countryOf(home)!.name}</option>}
          {COUNTRIES.filter((c) => c.code !== home).map((c) => (
            <option key={c.code} value={c.code}>{c.name}</option>
          ))}
        </select>
      </Field>
      {field('street', 'Street address', { autoComplete: 'street-address' })}
      <div className="two">
        {field('city', 'City', { autoComplete: 'address-level2' })}
        {field('state', NEEDS_STATE.has(value.country) ? 'State or province' : 'Region', { autoComplete: 'address-level1', placeholder: NEEDS_STATE.has(value.country) ? '' : 'Optional' })}
      </div>
      <div className="two">
        {field('postcode', 'Postal code', { autoComplete: 'postal-code', placeholder: value.country && !needsPostcode(value.country) ? 'Optional' : '' })}
        {field('phone', country ? `Phone (+${country.dial})` : 'Phone', { autoComplete: 'tel', inputMode: 'tel', type: 'tel' })}
      </div>
      {field('email', 'Email', { autoComplete: 'email', inputMode: 'email', type: 'email', autoCapitalize: 'none' }, 'The registry sends a link here that has to be opened once.')}
    </div>
  );
}

export const isEmpty = (c: Contact): boolean => Object.keys(EMPTY_CONTACT).every((k) => !c[k as ContactField]);
