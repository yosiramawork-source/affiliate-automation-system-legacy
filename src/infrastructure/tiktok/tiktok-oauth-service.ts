export interface TikTokOAuthConfig {
  apiBaseUrl?: string;
  authBaseUrl?: string;
  clientKey: string;
  clientSecret: string;
  redirectUri: string;
}

export interface TikTokTokenResponseData {
  access_token: string;
  expires_in: number;
  open_id: string;
  refresh_expires_in: number;
  refresh_token: string;
  scope: string;
  token_type: string;
  union_id?: string;
}

export interface TikTokTokenResponse {
  data?: TikTokTokenResponseData;
  error?: {
    code: string;
    log_id?: string;
    message: string;
  };
}

export interface TikTokUserInfo {
  avatar_url?: string;
  display_name?: string;
  open_id: string;
  union_id?: string;
}

export class TikTokOAuthService {
  private readonly clientKey: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly authBaseUrl: string;
  private readonly apiBaseUrl: string;

  constructor(config: TikTokOAuthConfig) {
    if (!config.clientKey || !config.clientSecret) {
      throw new Error("TikTok client key and client secret are required");
    }
    this.clientKey = config.clientKey;
    this.clientSecret = config.clientSecret;
    this.redirectUri = config.redirectUri;
    this.authBaseUrl = config.authBaseUrl ?? "https://www.tiktok.com/v2/auth/authorize/";
    this.apiBaseUrl = config.apiBaseUrl ?? "https://open.tiktokapis.com";
  }

  /**
   * Generates the TikTok user authorization URL for Login Kit and Content Posting API.
   */
  buildAuthorizeUrl(state: string, overrideRedirectUri?: string): string {
    const url = new URL(this.authBaseUrl);
    url.searchParams.set("client_key", this.clientKey);
    url.searchParams.set("scope", "user.info.basic,video.upload");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", overrideRedirectUri ?? this.redirectUri);
    url.searchParams.set("state", state);
    return url.toString();
  }

  /**
   * Exchanges authorization code for access and refresh tokens.
   */
  async exchangeCode(code: string, overrideRedirectUri?: string): Promise<TikTokTokenResponseData> {
    const endpoint = `${this.apiBaseUrl}/v2/oauth/token/`;
    const params = new URLSearchParams({
      client_key: this.clientKey,
      client_secret: this.clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: overrideRedirectUri ?? this.redirectUri
    });

    const response = await fetch(endpoint, {
      body: params.toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      method: "POST"
    });

    if (!response.ok) {
      throw new Error(`TikTok token exchange HTTP error: ${response.status} ${response.statusText}`);
    }

    const raw = (await response.json()) as Record<string, unknown>;

    if (raw.error) {
      const errCode = typeof raw.error === "object" && raw.error !== null ? (raw.error as { code?: string }).code : String(raw.error);
      const errMsg = typeof raw.error === "object" && raw.error !== null ? (raw.error as { message?: string }).message : String(raw.error_description ?? raw.error);
      if (errCode && errCode !== "ok" && errCode !== "0") {
        throw new Error(`TikTok token exchange error: ${errCode} - ${errMsg}`);
      }
    }

    // Support both root-level tokens (canonical TikTok v2) and nested data.access_token
    const dataObj = (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
    const accessToken = typeof dataObj.access_token === "string" ? dataObj.access_token : undefined;
    const openId = typeof dataObj.open_id === "string" ? dataObj.open_id : undefined;

    if (!accessToken || !openId) {
      throw new Error("TikTok token exchange returned invalid or empty token data");
    }

    return {
      access_token: accessToken,
      expires_in: Number(dataObj.expires_in ?? 86400),
      open_id: openId,
      refresh_expires_in: Number(dataObj.refresh_expires_in ?? 31536000),
      refresh_token: String(dataObj.refresh_token ?? ""),
      scope: String(dataObj.scope ?? ""),
      token_type: String(dataObj.token_type ?? "Bearer"),
      union_id: typeof dataObj.union_id === "string" ? dataObj.union_id : undefined
    };
  }

  /**
   * Refreshes an expired access token using the refresh token.
   */
  async refreshToken(refreshToken: string): Promise<TikTokTokenResponseData> {
    const endpoint = `${this.apiBaseUrl}/v2/oauth/token/`;
    const params = new URLSearchParams({
      client_key: this.clientKey,
      client_secret: this.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken
    });

    const response = await fetch(endpoint, {
      body: params.toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      method: "POST"
    });

    if (!response.ok) {
      throw new Error(`TikTok token refresh HTTP error: ${response.status} ${response.statusText}`);
    }

    const raw = (await response.json()) as Record<string, unknown>;

    if (raw.error) {
      const errCode = typeof raw.error === "object" && raw.error !== null ? (raw.error as { code?: string }).code : String(raw.error);
      const errMsg = typeof raw.error === "object" && raw.error !== null ? (raw.error as { message?: string }).message : String(raw.error_description ?? raw.error);
      if (errCode && errCode !== "ok" && errCode !== "0") {
        throw new Error(`TikTok token refresh error: ${errCode} - ${errMsg}`);
      }
    }

    const dataObj = (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
    const accessToken = typeof dataObj.access_token === "string" ? dataObj.access_token : undefined;

    if (!accessToken) {
      throw new Error("TikTok token refresh returned invalid or empty token data");
    }

    return {
      access_token: accessToken,
      expires_in: Number(dataObj.expires_in ?? 86400),
      open_id: String(dataObj.open_id ?? ""),
      refresh_expires_in: Number(dataObj.refresh_expires_in ?? 31536000),
      refresh_token: String(dataObj.refresh_token ?? refreshToken),
      scope: String(dataObj.scope ?? ""),
      token_type: String(dataObj.token_type ?? "Bearer"),
      union_id: typeof dataObj.union_id === "string" ? dataObj.union_id : undefined
    };
  }

  /**
   * Fetches user basic information (open_id, avatar, display name).
   */
  async fetchUserInfo(accessToken: string): Promise<TikTokUserInfo> {
    const endpoint = `${this.apiBaseUrl}/v2/user/info/?fields=open_id,union_id,avatar_url,display_name`;

    const response = await fetch(endpoint, {
      headers: {
        Authorization: `Bearer ${accessToken}`
      },
      method: "GET"
    });

    if (!response.ok) {
      throw new Error(`TikTok user info HTTP error: ${response.status} ${response.statusText}`);
    }

    const payload = (await response.json()) as {
      data?: { user?: TikTokUserInfo };
      error?: { code: string; message: string };
    };

    if (payload.error?.code && payload.error.code !== "ok" && payload.error.code !== "0") {
      throw new Error(`TikTok user info error: ${payload.error.code} - ${payload.error.message}`);
    }

    if (!payload.data?.user?.open_id) {
      throw new Error("TikTok user info returned empty user payload");
    }

    return payload.data.user;
  }
}
