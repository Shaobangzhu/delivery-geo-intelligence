import { randomUUID } from "node:crypto";
import type { Express, Response } from "express";
import type { Db } from "mongodb";
import { askSchema, createAnalyst, type Analyst } from "./agent.js";
import { createToolRegistry } from "./tools.js";
import { AnalystError, type ReadCoordinator } from "./types.js";
import { insightRequestSchema } from "./decision/insightContract.js";
import { createInsights, type Insights } from "./decision/insights.js";

function requestCancellation(response: Response) {
  const controller = new AbortController();
  const cancel = () => { if (!response.writableEnded) controller.abort(); };
  response.on("close", cancel);
  if (response.destroyed) cancel();
  return { signal: controller.signal, detach: () => response.off("close", cancel) };
}

export function registerAiRoutes(app: Express, db: Db, coordinate: ReadCoordinator,
  analyst: Analyst = createAnalyst(null, "unconfigured"), insights: Insights = createInsights(null, "unconfigured"),
  clock: () => Date = () => new Date()) {
  app.post("/api/ai/ask", async (request, response) => {
    const started = Date.now(), requestId = randomUUID(), input = askSchema.safeParse(request.body);
    response.setHeader("Cache-Control", "no-store");
    if (!input.success) {
      analyst.invalidQuestion(requestId, Date.now() - started);
      return response.status(400).json({ error: "Enter a question of 1–1000 characters.", code: "invalid_question", requestId });
    }
    const { signal, detach } = requestCancellation(response);
    try {
      const result = await analyst(input.data.question, createToolRegistry(db, coordinate), requestId, signal);
      if (!signal.aborted && !response.destroyed) return response.json(result);
    } catch (error) {
      const safe = error instanceof AnalystError ? error : new AnalystError("internal_failure", 503);
      if (!signal.aborted && !response.destroyed) return response.status(safe.status).json({ error: safe.message, code: safe.code, requestId });
    } finally { detach(); }
  });

  app.post("/api/ai/insights", async (request, response) => {
    const requestId = randomUUID(), input = insightRequestSchema.safeParse(request.body);
    response.setHeader("Cache-Control", "no-store");
    if (!input.success) return response.status(400).json({
      error: "Select a supported questionId.", code: "invalid_question", requestId
    });
    const { signal, detach } = requestCancellation(response);
    try {
      const result = await insights(db, coordinate, input.data.questionId, requestId, clock(), signal);
      if (!signal.aborted && !response.destroyed) return response.status(result.status).json(result.body);
    } catch {
      if (!signal.aborted && !response.destroyed) return response.status(503).json({
        error: new AnalystError("internal_failure", 503).message, code: "internal_failure", requestId
      });
    } finally { detach(); }
  });
}
