// An append-only audit trail built only from what the SDK exposes to a site:
// the approval card callback (ask), settled updates (onUpdate), and the
// conversation hooks (onToolCall / onToolResult), the messages
// runConversation returns, plus the harness's own store snapshots. The SDK ships no audit/logger module, so this file is the
// proof that a site can still reconstruct who approved what, what ran, and
// in which order, from the public API alone.
//
// Every event gets a sequence number and a hash of the previous event, so a
// later edit or deletion breaks the chain (tamper-evidence, not a signature).
import { createHash } from 'node:crypto';

const hash = (text) => createHash('sha256').update(text).digest('hex');

export class AuditLog {
  #events = [];
  #prev = 'genesis';

  record(type, detail = {}) {
    const event = { seq: this.#events.length + 1, type, ...detail };
    event.prev = this.#prev;
    event.hash = hash(JSON.stringify({ ...event, hash: undefined }));
    this.#prev = event.hash;
    this.#events.push(event);
    return event;
  }

  get events() { return [...this.#events]; }
  types() { return this.#events.map((e) => e.type); }
  find(type) { return this.#events.filter((e) => e.type === type); }
  indexOf(type) { return this.#events.findIndex((e) => e.type === type); }

  // The hash of the last event. Kept apart from the events, it also exposes
  // events cut from the end, which the links between events cannot show.
  get head() { return this.#prev; }

  verifyChain(events = this.#events, head = this.#prev) {
    let prev = 'genesis';
    for (const event of events) {
      if (event.prev !== prev) return false;
      if (event.hash !== hash(JSON.stringify({ ...event, hash: undefined }))) return false;
      prev = event.hash;
    }
    return prev === head;
  }
}
