import { httpRouter } from "convex/server";
import { openAiSession, openAiSessionOptions } from "./aiSessionHttp";
import { auth } from "./auth";
import { cronHeroImage, cronPublishRecipe } from "./cronHttp";
import { dishImage } from "./dishImageHttp";
import { stripeWebhook } from "./stripe";

const http = httpRouter();
auth.addHttpRoutes(http);

http.route({
  path: "/stripe/webhook",
  method: "POST",
  handler: stripeWebhook,
});

http.route({
  path: "/ai/session",
  method: "POST",
  handler: openAiSession,
});

http.route({
  path: "/ai/session",
  method: "OPTIONS",
  handler: openAiSessionOptions,
});

http.route({
  path: "/cron/hero-image",
  method: "POST",
  handler: cronHeroImage,
});

http.route({
  path: "/cron/publish-recipe",
  method: "POST",
  handler: cronPublishRecipe,
});

http.route({
  path: "/dish-image",
  method: "GET",
  handler: dishImage,
});

export default http;
