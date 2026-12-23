import { Injectable } from '@nestjs/common';
import { IntegrationEventBus } from '../../../shared/events/integration-event.bus';
import { PaymentRecordedEvent } from '../events/payment-recorded.event';
import { PaymentCancelledEvent } from '../events/payment-cancelled.event';

@Injectable()
export class PaymentDomainEventHandler {
  constructor(private readonly integrationBus: IntegrationEventBus) {}

  private toModePaiement(method?: string | null): string {
    if (method === 'cash') return 'ESPECES';
    if (method === 'check') return 'CHEQUE';
    if (method === 'card') return 'CARTE';
    return 'VIREMENT';
  }

  onPaymentRecorded(event: PaymentRecordedEvent) {
    console.log(
      '[payments] recorded',
      event.payment.toResponse(),
      'allocations:',
      event.allocations.length,
      'advance:',
      event.advanceAmount,
    );
    void this.integrationBus.publish({
      eventName: event.eventName,
      tenantId: event.payment.tenantId,
      occurredAt: new Date(),
      payload: {
        paymentId: event.payment.id,
        clientId: event.payment.clientId,
        reference: event.payment.reference,
        amount: event.payment.amount,
        montantTotal: event.payment.amount,
        invoiceIds: event.allocations.map((a) => a.invoiceId),
        amounts: event.allocations,
        advanceAmount: event.advanceAmount,
        paymentMethod: event.payment.paymentMethod,
        modePaiement: this.toModePaiement(event.payment.paymentMethod),
      },
    });
  }

  onPaymentCancelled(event: PaymentCancelledEvent) {
    console.log(
      '[payments] cancelled',
      event.payment.id,
      'reason:',
      event.reason,
    );
    void this.integrationBus.publish({
      eventName: event.eventName,
      tenantId: event.payment.tenantId,
      occurredAt: new Date(),
      payload: {
        paymentId: event.payment.id,
        clientId: event.payment.clientId,
        reference: event.payment.reference,
        amount: event.payment.amount,
        montantTotal: event.payment.amount,
        paymentMethod: event.payment.paymentMethod,
        modePaiement: this.toModePaiement(event.payment.paymentMethod),
        reason: event.reason,
      },
    });
  }
}
