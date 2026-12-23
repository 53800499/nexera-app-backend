import { Injectable } from '@nestjs/common';
import { IntegrationEventBus } from '../../../shared/events/integration-event.bus';
import { InvoiceCreatedEvent } from '../events/invoice-created.event';
import { InvoiceIssuedEvent } from '../events/invoice-issued.event';
import { InvoiceCancelledEvent } from '../events/invoice-cancelled.event';
import { InvoiceSentEvent } from '../events/invoice-sent.event';
import { CreditNoteIssuedEvent } from '../events/credit-note-issued.event';

@Injectable()
export class InvoiceDomainEventHandler {
  constructor(private readonly integrationBus: IntegrationEventBus) {}

  onInvoiceCreated(event: InvoiceCreatedEvent) {
    console.log('[invoices] created', event.invoice.toResponse());
  }

  onInvoiceIssued(event: InvoiceIssuedEvent) {
    console.log('[invoices] issued', event.invoice.id, event.finalNumber);
    void this.integrationBus.publish({
      eventName: event.eventName,
      tenantId: event.invoice.tenantId,
      occurredAt: event.issueDate,
      payload: {
        invoiceId: event.invoice.id,
        clientId: event.invoice.clientId,
        number: event.finalNumber,
        baseHt: event.invoice.baseHt,
        montantHt: event.invoice.baseHt,
        totalTtc: event.invoice.totalTtc,
        montantTotal: event.invoice.totalTtc,
        amountDue: event.invoice.amountDue,
        lines: event.lines,
        issueDate: event.issueDate,
      },
    });
  }

  onInvoiceCancelled(event: InvoiceCancelledEvent) {
    console.log(
      '[invoices] cancelled',
      event.originalInvoice.id,
      'creditNote:',
      event.creditNoteId,
    );
    void this.integrationBus.publish({
      eventName: event.eventName,
      tenantId: event.originalInvoice.tenantId,
      occurredAt: new Date(),
      payload: {
        originalInvoiceId: event.originalInvoice.id,
        clientId: event.originalInvoice.clientId,
        creditNoteId: event.creditNoteId,
        creditNoteNumber: event.creditNoteNumber,
        number: event.creditNoteNumber,
        amount: event.creditNoteAmount,
        montantTotal: event.creditNoteAmount,
        montantHt: event.originalInvoice.baseHt,
        lines: event.lines,
      },
    });
  }

  onCreditNoteIssued(event: CreditNoteIssuedEvent) {
    console.log(
      '[invoices] credit_note.issued',
      event.creditNote.id,
      'original:',
      event.originalInvoiceId,
    );
    void this.integrationBus.publish({
      eventName: event.eventName,
      tenantId: event.creditNote.tenantId,
      occurredAt: event.issueDate,
      payload: {
        creditNoteId: event.creditNote.id,
        clientId: event.creditNote.clientId,
        creditNoteNumber: event.creditNote.number,
        number: event.creditNote.number,
        originalInvoiceId: event.originalInvoiceId,
        baseHt: event.creditNote.baseHt,
        montantHt: event.creditNote.baseHt,
        totalTtc: event.creditNote.totalTtc,
        montantTotal: event.creditNote.totalTtc,
        lines: event.lines,
        issueDate: event.issueDate,
      },
    });
  }

  onInvoiceSent(event: InvoiceSentEvent) {
    console.log('[invoices] sent', event.invoice.id, event.recipientEmail);
    void this.integrationBus.publish({
      eventName: event.eventName,
      tenantId: event.invoice.tenantId,
      occurredAt: new Date(),
      payload: {
        invoiceId: event.invoice.id,
        recipientEmail: event.recipientEmail,
      },
    });
  }
}
