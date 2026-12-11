import { conditionsHold, fillTemplate, type Subject } from './automation.service';

const s: Subject = {
  name: '№ 15', client: 'ТОВ Альфа', ownerId: null, amount: 1234.5, currency: 'UAH', phone: '0501234567', status: 'delivered',
  pipelineId: 'p1', stageId: 's1', companyId: null, contactId: null, dealId: null,
};

describe('automation rules', () => {
  it('fills placeholders and drops unknown values', () => {
    expect(fillTemplate('Замовлення {{name}} для {{ client }}: {{amount}}', s)).toBe('Замовлення № 15 для ТОВ Альфа: 1 234,50 UAH');
    expect(fillTemplate('Передзвонити {{client}} {{phone}} {{unknown}}', { ...s, client: null })).toBe('Передзвонити 0501234567 {{unknown}}');
  });

  it('checks only the conditions that apply to the event', () => {
    expect(conditionsHold('order.created', { minAmount: 1000 }, s)).toBe(true);
    expect(conditionsHold('order.created', { minAmount: 2000 }, s)).toBe(false);
    expect(conditionsHold('order.created', { minAmount: 1 }, { ...s, amount: null })).toBe(false);
    expect(conditionsHold('order.created', { stageId: 'other' }, s)).toBe(true); // not a deal event
    expect(conditionsHold('deal.moved', { pipelineId: 'p1', stageId: 's2' }, s)).toBe(false);
    expect(conditionsHold('shipment.status_changed', { shipmentStatus: 'delivered' }, s)).toBe(true);
    expect(conditionsHold('shipment.status_changed', { shipmentStatus: 'returned' }, s)).toBe(false);
    expect(conditionsHold('call.missed', { minAmount: 5 }, s)).toBe(true);
  });
});
