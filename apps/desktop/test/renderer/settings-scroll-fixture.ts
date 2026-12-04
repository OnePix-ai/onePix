import { vi } from "vitest";

export function mockSettingsScroll() {
  const targets = new Map<Element, IntersectionObserverCallback>();
  class MockIntersectionObserver {
    private readonly observed = new Set<Element>();

    constructor(private readonly callback: IntersectionObserverCallback) {}

    observe(target: Element) {
      this.observed.add(target);
      targets.set(target, this.callback);
    }

    disconnect() {
      for (const target of this.observed) targets.delete(target);
      this.observed.clear();
    }
  }
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  return {
    isObserving(container: ParentNode) {
      return [...targets.keys()].some(target => container.contains(target));
    },
    reveal(container: ParentNode = document) {
      for (const [target, callback] of Array.from(targets)) {
        if (container.contains(target)) {
          callback([{ target, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
        }
      }
    },
  };
}
