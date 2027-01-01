// The part of Workers' HTMLRewriter that worker/src/mail/html.ts uses, over the browser's parser.
// DOMParser documents are inert: nothing in them runs or loads.
interface Handlers { element(e: RewriterElement): void }

class RewriterElement {
  readonly #el: Element;
  constructor(el: Element) { this.#el = el; }
  get tagName() { return this.#el.localName; }
  get attributes() { return [...this.#el.attributes].map((a) => [a.name, a.value] as const)[Symbol.iterator](); }
  getAttribute(name: string) { return this.#el.getAttribute(name); }
  setAttribute(name: string, value: string) { this.#el.setAttribute(name, value); return this; }
  removeAttribute(name: string) { this.#el.removeAttribute(name); return this; }
  remove() { this.#el.remove(); return this; }
}

export class HTMLRewriter {
  readonly #rules: [string, Handlers][] = [];
  on(selector: string, handlers: Handlers) { this.#rules.push([selector, handlers]); return this; }

  transform(response: Response): Response {
    const rewrite = (html: string) => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      for (const [selector, handlers] of this.#rules) for (const el of doc.querySelectorAll(selector)) handlers.element(new RewriterElement(el));
      return doc.head.innerHTML + doc.body.innerHTML;
    };
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode(rewrite(await response.text())));
        controller.close();
      },
    });
    return new Response(body, { headers: response.headers });
  }
}
