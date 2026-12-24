// The people a Gallery file can be sent to on WhatsApp: customers and
// suppliers with a phone number WhatsApp can use.
import { whatsappNumber } from './share-actions';

export type ContactLike = { id: string; name: string; phone?: string | null; contactName?: string | null };
export type WhatsappContact = { key: string; id: string; kind: 'customer' | 'supplier'; name: string; detail: string; phone: string; number: string };

const matches = (contact: WhatsappContact, query: string) => {
  const text = query.trim().toLowerCase();
  if (!text) return true;
  const digits = text.replace(/\D/g, '');
  return contact.name.toLowerCase().includes(text) || contact.detail.toLowerCase().includes(text) || (digits.length >= 3 && contact.number.includes(digits));
};

/** Customers then suppliers merged by name, with a valid WhatsApp number, filtered by name, contact person or phone. */
export function whatsappContacts(customers: ContactLike[], suppliers: ContactLike[], query = ''): WhatsappContact[] {
  const people: WhatsappContact[] = [];
  for (const [kind, list] of [['customer', customers], ['supplier', suppliers]] as const) {
    for (const contact of list) {
      const number = whatsappNumber(contact.phone);
      if (!number) continue;
      const role = kind === 'customer' ? 'Customer' : 'Supplier';
      people.push({ key: `${kind}-${contact.id}`, id: contact.id, kind, name: contact.name, detail: contact.contactName ? `${role} · ${contact.contactName}` : role, phone: contact.phone!.trim(), number });
    }
  }
  return people.filter((contact) => matches(contact, query)).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/** How many contacts were left out for having no usable number. */
export const contactsWithoutNumber = (customers: ContactLike[], suppliers: ContactLike[]) => [...customers, ...suppliers].filter((contact) => !whatsappNumber(contact.phone)).length;
