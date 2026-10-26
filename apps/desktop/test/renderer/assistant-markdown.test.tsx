// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AssistantMarkdown } from "../../src/renderer/src/features/tasks/AssistantMarkdown.js";

afterEach(cleanup);

function show(text: string) {
  const { container } = render(<AssistantMarkdown>{text}</AssistantMarkdown>);
  return {
    container,
    urls: [...container.querySelectorAll(".assistant-markdown-url")].map(node => node.textContent),
    links: [...container.querySelectorAll(".assistant-markdown-link")],
  };
}

it.each(["），已登记为全局资产", "。已保存", "】参考图", "，下一步保存"])(
  "ends a plain web URL before Chinese closing punctuation: %s",
  suffix => {
    const url = "https://pipandposy.co.uk/wp-content/uploads/2024/04/Pip.jpg";
    const { container, urls, links } = show(`${url}${suffix}`);
    expect(urls).toEqual([url]);
    expect(links[0]?.textContent).not.toContain(suffix);
    expect(container.textContent).toContain(suffix);
  },
);

it("preserves Unicode URL paths and explicit Markdown destinations with fullwidth parentheses", () => {
  const plain = "https://example.com/角色/皮普（正面）.jpg?标签=朋友";
  const explicit = "https://example.com/参考（正面）.jpg";
  const { container, urls } = show(`${plain}\n\n[原\\[图\\]](${explicit})`);
  expect(urls).toEqual([encodeURI(plain), encodeURI(explicit)]);
  expect(container.textContent).toContain("原[图]");
});

it("preserves explicit autolinks and percent-encoded punctuation in destinations", () => {
  const explicit = "https://example.com/参考），已登记.jpg";
  const encoded = "https://example.com/reference%EF%BC%89.jpg";
  const { urls } = show(`<${explicit}> ${encoded}`);
  expect(urls).toEqual([encodeURI(explicit), encoded]);
});

it("retains balanced URL parentheses and existing English punctuation boundaries", () => {
  const first = "https://example.com/a_(b).jpg";
  const second = "https://example.com/characters/";
  const { container, urls } = show(`${first}. (${second})`);
  expect(urls).toEqual([first, second]);
  expect(container.textContent).toContain(`${first} (${first}).`);
  expect(container.textContent).toContain(`(${second} (${second}))`);
});

it("keeps escaped Markdown and code literal instead of treating them as new destinations", () => {
  const url = "https://example.com/Pip.jpg";
  const { container, urls } = show(`\\[原图\\]\\( ${url} \\)\n\n\`${url}），说明\``);
  expect(urls).toEqual([url]);
  expect(container.querySelector("code")?.textContent).toBe(`${url}），说明`);
  expect(container.textContent).toContain("[原图](");
});

it("preserves unsafe URL and remote HTML/image filtering", () => {
  const { container, urls } = show('[unsafe](javascript:alert%281%29) [data](data:text/html,test) [file](file:///tmp/file) ![image](https://example.com/remote.jpg) <img src="https://example.com/raw.jpg">');
  expect(urls).toEqual([]);
  expect(container.querySelector("a, img, script")).toBeNull();
  expect(container.textContent).toContain("unsafe");
  expect(container.textContent).toContain("image");
});
