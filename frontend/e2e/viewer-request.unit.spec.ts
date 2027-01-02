import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import aiCrawlers from "../../backend/controlbox/ai_crawlers.json" with { type: "json" };

type Header = { value: string };
type ViewerRequest = { uri: string; headers: Record<string, Header> };
type Answer = { statusCode?: number; headers: Record<string, Header> };

/** CloudFront's function as Terraform fills it in (infra/terraform/web/cloudfront.tf). */
const source = readFileSync(new URL("../../infra/terraform/web/viewer_request.js", import.meta.url), "utf8")
  .replace("${training_crawlers}", JSON.stringify(aiCrawlers.training.map((name) => name.toLowerCase())));
const handler = new Function(`${source}; return handler;`)() as (event: { request: ViewerRequest; viewer: { ip: string } }) => Answer;

const visit = (agent: string | null, uri = "/") => handler({
  request: {
    uri,
    headers: {
      host: { value: "udem.wat2do.io" },
      "x-wat2do-viewer-ip": { value: "sent by the visitor" },
      ...(agent === null ? {} : { "user-agent": { value: agent } }),
    },
  },
  viewer: { ip: "192.0.2.7" },
});

test("a crawler that trains AI is refused on every page and the API, and still reads robots.txt", () => {
  const agents = [
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
    "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
    "CCBot/2.0 (https://commoncrawl.org/faq/)",
    "meta-externalagent/1.1",
    "gptbot",
  ];
  for (const agent of agents) {
    for (const uri of ["/", "/event/18026", "/api/events", "/api/discovery"]) {
      const answer = visit(agent, uri);
      expect(answer.statusCode, `${agent} on ${uri}`).toBe(403);
      expect(answer.headers["cache-control"]!.value).toBe("no-store");
    }
    expect(visit(agent, "/robots.txt").statusCode).toBeUndefined();
  }
});

test("people, search engines, link previews and assistants pass, with the host and address CloudFront saw", () => {
  const agents = [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)",
    "Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)",
    "Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)",
    "facebookexternalhit/1.1",
    "",
    null,
  ];
  for (const agent of agents) {
    const request = visit(agent);
    expect(request.statusCode, String(agent)).toBeUndefined();
    expect(request.headers["x-forwarded-host"]).toEqual({ value: "udem.wat2do.io" });
    expect(request.headers["x-wat2do-viewer-ip"]).toEqual({ value: "192.0.2.7" });
  }
});
