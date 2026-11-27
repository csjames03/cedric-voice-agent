import type { Content, FunctionCall } from '@google/genai';
import type { ChatModel, ModelStep } from './TextAgent.js';

/**
 * A tiny rule-based stand-in for the LLM (AGENT_MODEL=offline). It is NOT the product: it exists so the server,
 * tools, state machine and UI can run end to end without a Gemini key (dev, CI, screenshots).
 * Understands: "add contact First Last, email, phone", "first name X", "last name X", "email X", "phone X",
 * "account X", "yes", "cancel", "what did you do", "where is save".
 */
export class OfflineChatModel implements ChatModel {
  private queue: FunctionCall[] = [];
  private n = 0;

  async generate(history: Content[]): Promise<ModelStep> {
    const last = history.at(-1);
    const fr = last?.parts?.find((p) => p.functionResponse)?.functionResponse;
    if (!fr) {
      const text = last?.parts?.map((p) => p.text ?? '').join(' ') ?? '';
      this.queue = this.plan(text);
      if (!this.queue.length) {
        return this.say('I can help you create a contact. Try: "add contact Maria Santos, maria@acme.com".');
      }
    } else {
      const res = (fr.response ?? {}) as Record<string, unknown>;
      if (!res.ok || !this.queue.length) {
        this.queue = [];
        return this.say(this.describe(fr.name ?? '', res));
      }
    }
    const next = this.queue.shift()!;
    return this.call(next);
  }

  private plan(raw: string): FunctionCall[] {
    const t = raw.trim();
    const calls: FunctionCall[] = [];
    const c = (name: string, args: Record<string, unknown> = {}) =>
      calls.push({ id: `o${++this.n}`, name, args });
    if (/\b(cancel|never ?mind)\b/i.test(t)) return (c('cancel_task'), calls);
    if (/what (did|have) you (just )?do/i.test(t)) return (c('get_action_log'), calls);
    if (/where/i.test(t))
      return (c('point_to', { target: /create/i.test(t) ? 'create_button' : 'save_button' }), calls);
    if (/^(yes|yep|yeah|go ahead|save( it)?|correct|sounds good)\b/i.test(t)) {
      c('save_record', { user_confirmed: true });
      c('verify_record');
      return calls;
    }
    const fields: Record<string, string> = {};
    const email = /[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(t)?.[0];
    if (email) fields.email = email;
    const phone = /\+?\d[\d\s-]{6,}\d/.exec(t)?.[0];
    if (phone) fields.phone = phone.trim();
    const add = /add (?:a )?(?:new )?contact\s*(?:named\s+)?([^,]*)/i.exec(t);
    if (add) {
      c('open_create_contact');
      const words = (add[1] ?? '')
        .trim()
        .split(/\s+/)
        .filter((w) => w && !w.includes('@'));
      if (words.length === 1) fields.lastName = words[0]!;
      if (words.length >= 2) {
        fields.firstName = words[0]!;
        fields.lastName = words.slice(1).join(' ');
      }
    }
    const one = (re: RegExp, key: string) => {
      const m = re.exec(t);
      if (m?.[1]) fields[key] = m[1].trim();
    };
    one(/first name (?:is |to )?([\w'-]+)/i, 'firstName');
    one(/(?:actually it'?s|it'?s actually) ([\w'-]+)/i, 'firstName');
    one(/last name (?:is |to )?([\w' -]+)/i, 'lastName');
    one(/title (?:is |to )?([\w ]+)/i, 'title');
    const account = /account (?:is |to )?(.+)$/i.exec(t)?.[1]?.trim();
    if (Object.keys(fields).length) c('set_fields', fields);
    if (account) c('set_account', { name: account });
    if (calls.length && (fields.lastName || add || Object.keys(fields).length || account))
      c('request_confirmation');
    return calls;
  }

  private describe(name: string, r: Record<string, unknown>): string {
    if (!r.ok) {
      if (r.status === 'candidates')
        return `I found several accounts: ${(r.candidates as string[]).join(', ')}. Which one?`;
      if (r.status === 'not_found') return "I couldn't find that account.";
      if (r.errors)
        return `The CRM didn't accept that: ${(r.errors as { message: string }[]).map((e) => e.message).join('; ')}.`;
      return `That didn't work: ${String(r.error ?? 'unknown error')}.`;
    }
    switch (name) {
      case 'request_confirmation': {
        const v = r.values as Record<string, string>;
        const list = Object.entries(v)
          .map(([k, x]) => `${k} ${x}`)
          .join(', ');
        return `Here's what I have: ${list}.${r.email_spelled ? ` Email spelled ${r.email_spelled}.` : ''} Shall I save it?`;
      }
      case 'verify_record':
        return `Saved and checked. ${(r.stored as { name: string }).name} is in the CRM.`;
      case 'cancel_task':
        return 'Cancelled. Nothing was saved.';
      case 'get_action_log':
        return (
          (r.actions as { what: string }[]).map((a, i) => `${i + 1}. ${a.what}.`).join(' ') || 'Nothing yet.'
        );
      case 'point_to':
        return "It's highlighted on screen now.";
      case 'open_create_contact':
        return 'The form is open. What is the last name?';
      default:
        return 'Done.';
    }
  }

  private say(text: string): ModelStep {
    return { content: { role: 'model', parts: [{ text }] }, text, calls: [] };
  }

  private call(fc: FunctionCall): ModelStep {
    const narration: Record<string, string> = {
      open_create_contact: "I'll open Contacts and click Create Contact.",
      set_fields: "I'll fill in the fields.",
      set_account: "I'll look up the account.",
      save_record: "I'll click Save.",
      verify_record: "Now I'll check the saved record.",
      cancel_task: "I'll cancel this.",
    };
    const text = narration[fc.name ?? ''] ?? '';
    return {
      content: { role: 'model', parts: [...(text ? [{ text }] : []), { functionCall: fc }] },
      text,
      calls: [fc],
    };
  }
}
