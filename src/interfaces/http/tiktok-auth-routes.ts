import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApplicationDatabase } from "../../application/database/application-transaction.js";
import {
  requireInteger,
  requireNonEmptyString,
  requireObject,
  requireUuid,
  validateCommandContext
} from "../../application/commands/command-context.js";
import { applicationError } from "../../application/errors/application-errors.js";
import { linkTikTokAccount } from "../../application/operations/tiktok-account-commands.js";
import type { TikTokDraftUploadHandler } from "../../application/workflow/tiktok-draft-upload-handler.js";
import type { AccessConfig } from "../../config/runtime.js";
import { OAuthStateStore } from "../../infrastructure/security/oauth-state-store.js";
import { TokenVault } from "../../infrastructure/security/token-vault.js";
import { TikTokOAuthService } from "../../infrastructure/tiktok/tiktok-oauth-service.js";
import { requireInternalAccess } from "./internal-access.js";

export interface TikTokAuthRoutesDependencies {
  access?: AccessConfig;
  database: ApplicationDatabase;
  oauthService: TikTokOAuthService;
  stateStore: OAuthStateStore;
  uploadHandler?: TikTokDraftUploadHandler;
  vault: TokenVault;
}

export function registerTikTokAuthRoutes(
  app: FastifyInstance,
  deps: TikTokAuthRoutesDependencies
): void {
  const { oauthService, stateStore, vault, database } = deps;

  // 1. Authorize redirect
  app.get(
    "/v1/auth/tiktok/authorize",
    async (
      request: FastifyRequest<{
        Querystring: { accountId?: string; redirectUrl?: string };
      }>,
      reply: FastifyReply
    ) => {
      const state = stateStore.createState({
        accountId: request.query.accountId,
        redirectUrl: request.query.redirectUrl
      });

      const authUrl = oauthService.buildAuthorizeUrl(state);
      return reply.redirect(authUrl);
    }
  );

  // 2. OAuth Callback
  app.get(
    "/v1/auth/tiktok/callback",
    async (
      request: FastifyRequest<{
        Querystring: {
          code?: string;
          error?: string;
          error_description?: string;
          state?: string;
        };
      }>,
      reply: FastifyReply
    ) => {
      const { code, state, error, error_description } = request.query;

      if (error) {
        return reply.status(400).type("text/html").send(`
          <!DOCTYPE html>
          <html>
          <head><title>TikTok Authorization Failed</title></head>
          <body style="font-family: sans-serif; padding: 40px; text-align: center;">
            <h1 style="color: #FE2C55;">Authorization Failed</h1>
            <p>TikTok returned an error: <strong>${escapeHtml(error)}</strong></p>
            <p>${escapeHtml(error_description ?? "")}</p>
          </body>
          </html>
        `);
      }

      if (!state || !code) {
        return reply.status(400).type("text/html").send(`
          <!DOCTYPE html>
          <html>
          <head><title>Bad Request</title></head>
          <body style="font-family: sans-serif; padding: 40px; text-align: center;">
            <h1 style="color: #FE2C55;">Invalid Request</h1>
            <p>Missing 'code' or 'state' parameter.</p>
          </body>
          </html>
        `);
      }

      const stateValidation = stateStore.consumeState(state);
      if (!stateValidation.valid) {
        return reply.status(400).type("text/html").send(`
          <!DOCTYPE html>
          <html>
          <head><title>State Validation Failed</title></head>
          <body style="font-family: sans-serif; padding: 40px; text-align: center;">
            <h1 style="color: #FE2C55;">State Validation Failed</h1>
            <p>The state parameter is invalid or has expired. Please try connecting your account again.</p>
          </body>
          </html>
        `);
      }

      try {
        // Exchange code for tokens
        const tokenData = await oauthService.exchangeCode(code);

        // Fetch user profile
        let userInfo: { avatar_url?: string; display_name?: string; open_id: string } = {
          avatar_url: undefined,
          display_name: "TikTok Creator",
          open_id: tokenData.open_id
        };
        try {
          const fetched = await oauthService.fetchUserInfo(tokenData.access_token);
          userInfo = { ...fetched };
        } catch {
          // If user info fails, open_id from tokenData is sufficient
        }

        // Store tokens securely in vault
        const credentialRef = await vault.storeTikTokCredential({
          accessToken: tokenData.access_token,
          accessTokenExpiresAt: Date.now() + tokenData.expires_in * 1000,
          accountId: stateValidation.metadata?.accountId,
          avatarUrl: userInfo.avatar_url,
          displayName: userInfo.display_name,
          openId: tokenData.open_id,
          platform: "tiktok",
          refreshExpiresAt: Date.now() + tokenData.refresh_expires_in * 1000,
          refreshToken: tokenData.refresh_token,
          scope: tokenData.scope,
          tokenType: tokenData.token_type,
          unionId: tokenData.union_id,
          updatedAt: new Date().toISOString()
        });

        // Link with CQRS account model
        const targetAccountId = stateValidation.metadata?.accountId;
        const correlationId = randomUUID();
        const linkResult = await linkTikTokAccount(database, {
          accountId: targetAccountId,
          avatarUrl: userInfo.avatar_url,
          context: {
            accountId: targetAccountId ?? randomUUID(),
            actorReference: `tiktok:${tokenData.open_id}`,
            actorType: "system",
            correlationId,
            idempotencyKey: `oauth-link-${tokenData.open_id}-${state}`,
            policyVersion: "v1",
            requestId: request.id
          },
          credentialReference: credentialRef,
          displayName: userInfo.display_name,
          openId: tokenData.open_id
        });

        return reply.status(200).type("text/html").send(`
          <!DOCTYPE html>
          <html>
          <head>
            <title>TikTok Account Connected</title>
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <style>
              body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f0f13; color: #fff; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
              .card { background: #1a1a24; border-radius: 16px; padding: 36px; max-width: 440px; text-align: center; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
              .avatar { width: 80px; height: 80px; border-radius: 50%; margin-bottom: 16px; border: 3px solid #25F4EE; }
              .btn { background: #25F4EE; color: #000; font-weight: 600; padding: 12px 24px; border-radius: 8px; text-decoration: none; display: inline-block; margin-top: 20px; }
            </style>
          </head>
          <body>
            <div class="card">
              ${userInfo.avatar_url ? `<img src="${escapeHtml(userInfo.avatar_url)}" class="avatar" />` : ""}
              <h2 style="color: #25F4EE; margin: 0 0 8px 0;">Connected Successfully!</h2>
              <p style="font-size: 18px; margin: 0 0 16px 0;"><strong>${escapeHtml(userInfo.display_name ?? "TikTok Creator")}</strong></p>
              <p style="color: #8e8ea0; font-size: 14px;">Your TikTok account has been connected with Affiliate Automation.<br>OpenID: <code>${escapeHtml(tokenData.open_id)}</code></p>
              <p style="color: #8e8ea0; font-size: 13px;">Account ID: <code>${escapeHtml(linkResult.accountId)}</code></p>
            </div>
          </body>
          </html>
        `);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return reply.status(500).type("text/html").send(`
          <!DOCTYPE html>
          <html>
          <head><title>Connection Error</title></head>
          <body style="font-family: sans-serif; padding: 40px; text-align: center;">
            <h1 style="color: #FE2C55;">OAuth Error</h1>
            <p>Failed to exchange token with TikTok: ${escapeHtml(msg)}</p>
          </body>
          </html>
        `);
      }
    }
  );

  // 3. Terms of Service Endpoint
  app.get("/terms", async (_request, reply) => {
    return reply.type("text/html").send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Terms of Service - Affiliate Automation</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>body { font-family: sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; line-height: 1.6; }</style>
      </head>
      <body>
        <h1>Terms of Service</h1>
        <p><strong>Affiliate Automation</strong></p>
        <p>Last updated: October 2026</p>
        <h2>1. Overview</h2>
        <p>Affiliate Automation is a creator enablement application designed to help affiliate marketing creators research products, organize visual assets, and prepare video drafts for publishing to TikTok.</p>
        <h2>2. Use of TikTok APIs</h2>
        <p>By connecting your TikTok account, you grant Affiliate Automation permission to upload video drafts to your TikTok inbox via the official TikTok Content Posting API. We do not post content publicly without your manual review and approval in TikTok.</p>
        <h2>3. Data Usage</h2>
        <p>We only request the minimum permissions necessary (<code>user.info.basic</code> and <code>video.upload</code>). Tokens are encrypted and stored securely.</p>
      </body>
      </html>
    `);
  });

  // 4. Privacy Policy Endpoint
  app.get("/privacy", async (_request, reply) => {
    return reply.type("text/html").send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Privacy Policy - Affiliate Automation</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>body { font-family: sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; line-height: 1.6; }</style>
      </head>
      <body>
        <h1>Privacy Policy</h1>
        <p><strong>Affiliate Automation</strong></p>
        <p>Last updated: October 2026</p>
        <h2>1. Information We Collect</h2>
        <p>When you authorize Affiliate Automation using TikTok Login Kit, we receive your TikTok OpenID, avatar URL, and display name. We never receive or store your TikTok password.</p>
        <h2>2. How We Use Information</h2>
        <p>Your authentication tokens are used exclusively to upload affiliate marketing video drafts to your TikTok inbox upon your request.</p>
        <h2>3. Data Protection</h2>
        <p>All access and refresh tokens are encrypted at rest using AES-256-GCM. We never share or sell your data to third parties.</p>
      </body>
      </html>
    `);
  });

  // 5. TikTok Draft Upload Command Route
  if (deps.uploadHandler && deps.access) {
    const { uploadHandler, access } = deps;
    app.post(
      "/v1/commands/accounts/:accountId/publications/:publicationId/tiktok-draft-upload",
      {
        preHandler: async (request) => {
          requireInternalAccess(request, access);
        }
      },
      async (request, reply) => {
        const body = requireObject(request.body, "body");
        const params = requireObject(request.params, "params");
        const accountId = requireUuid(params.accountId, "params.accountId");
        const publicationId = requireUuid(params.publicationId, "params.publicationId");
        const context = routeContext(body, request.id, accountId);

        const expectedState = requireTikTokUploadState(body.expectedState);
        const expectedVersion = requireInteger(body.expectedVersion, "body.expectedVersion");
        const videoFilePath = requireNonEmptyString(body.videoFilePath, "body.videoFilePath");

        const result = await uploadHandler.execute({
          accountId,
          context,
          expectedState,
          expectedVersion,
          publicationId,
          videoFilePath
        });

        return reply.status(200).send(result);
      }
    );
  }
}

function requireTikTokUploadState(value: unknown): "publishing" {
  if (value !== undefined && value !== "publishing") {
    throw applicationError("validation_error", "body.expectedState must be 'publishing'.");
  }
  return "publishing";
}

function routeContext(body: Record<string, unknown>, requestId: string, accountId: string) {
  const context = validateCommandContext({ ...requireObject(body.context, "body.context"), requestId });
  if (context.accountId !== accountId) {
    throw applicationError("ownership_error", "The route account does not match the command account.");
  }

  return context;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
