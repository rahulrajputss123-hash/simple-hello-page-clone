import { describe, expect, it } from "vitest";
import { toPlainText } from "@/lib/text/plain-text";

describe("toPlainText", () => {
  it("removes tags and decodes entities", () => {
    expect(toPlainText("<p>Install &amp; register</p><p>Get &quot;5&quot; coins&nbsp;now</p>")).toBe(
      'Install & register\n\nGet "5" coins now',
    );
  });
  it("handles br, li and numeric entities", () => {
    expect(toPlainText("Step 1<br/>Step 2<ul><li>a</li><li>b&#39;s</li></ul>")).toBe("Step 1\nStep 2\n• a\n• b's");
    expect(toPlainText("it&#x27;s")).toBe("it's");
  });
  it("handles entity-encoded html", () => {
    expect(toPlainText("&lt;b&gt;Bold&lt;/b&gt; &amp;amp; more")).toBe("Bold & more");
  });
  it("drops script/style blocks with their content", () => {
    expect(toPlainText("Hi<script>alert(1)</script><style>p{}</style>there")).toBe("Hithere");
  });
  it("keeps plain text, links and lone angle brackets", () => {
    expect(toPlainText("Spend > $5 at https://a.com/x?y=1&z=2")).toBe("Spend > $5 at https://a.com/x?y=1&z=2");
  });
  it("is safe for non-strings and drops unknown/invalid entities", () => {
    expect(toPlainText(null)).toBe("");
    expect(toPlainText(undefined)).toBe("");
    expect(toPlainText(42)).toBe("");
    expect(toPlainText("a&#0;b &unknownthing; c")).toBe("ab &unknownthing; c");
  });
});
