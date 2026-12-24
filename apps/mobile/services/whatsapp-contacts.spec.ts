import { describe, expect, it } from 'vitest';
import { contactsWithoutNumber, whatsappContacts } from './whatsapp-contacts';

const customers = [
  { id: 'c1', name: 'Ravi Traders', phone: '98765 43210' },
  { id: 'c2', name: 'no phone', phone: null },
  { id: 'c3', name: 'Anita Glass', phone: '+971 50 123 4567', contactName: 'Anita' },
];
const suppliers = [{ id: 's1', name: 'Bharat Aluminium', phone: '09812345678', contactName: 'Mr Gupta' }, { id: 's2', name: 'Bad number', phone: '123' }];

describe('WhatsApp contacts for sending a Gallery file', () => {
  it('lists customers and suppliers with a usable number, by name', () => {
    expect(whatsappContacts(customers, suppliers).map((contact) => [contact.name, contact.kind, contact.number])).toEqual([
      ['Anita Glass', 'customer', '971501234567'],
      ['Bharat Aluminium', 'supplier', '919812345678'],
      ['Ravi Traders', 'customer', '919876543210'],
    ]);
    expect(contactsWithoutNumber(customers, suppliers)).toBe(2);
  });

  it('says who each person is', () => {
    const [anita, bharat] = whatsappContacts(customers, suppliers);
    expect(anita.detail).toBe('Customer · Anita');
    expect(bharat.detail).toBe('Supplier · Mr Gupta');
  });

  it('finds people by name, contact person or phone digits', () => {
    expect(whatsappContacts(customers, suppliers, 'ravi').map((contact) => contact.id)).toEqual(['c1']);
    expect(whatsappContacts(customers, suppliers, 'gupta').map((contact) => contact.id)).toEqual(['s1']);
    expect(whatsappContacts(customers, suppliers, '12345').map((contact) => contact.id)).toEqual(['c3', 's1']);
    expect(whatsappContacts(customers, suppliers, 'supplier').map((contact) => contact.id)).toEqual(['s1']);
    expect(whatsappContacts(customers, suppliers, 'nobody')).toEqual([]);
  });
});
