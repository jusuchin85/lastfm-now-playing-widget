export interface ValidatedSmokeConfig {
  readonly baseUrl: string;
  readonly username: string;
  readonly expectMaintenance: boolean;
  readonly secretCandidates: readonly string[];
}

export interface SmokeSummary {
  readonly event: "SMOKE_PASSED";
  readonly mode: "active" | "maintenance";
  readonly checkedRoutes: readonly string[];
  readonly pngDimensions?: {
    readonly width: number;
    readonly height: number;
  };
  readonly svgBytes?: number;
  readonly pngBytes?: number;
  readonly cacheSharedPreservedFetchedAt?: boolean;
}

export function validateSmokeConfig(
  env?: Readonly<Record<string, string | undefined>>,
): ValidatedSmokeConfig;

export interface SmokeFetchResponse {
  readonly status: number;
  readonly headers: Headers;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type SmokeFetch = (url: string, init?: RequestInit) => Promise<SmokeFetchResponse>;

export function runSmokeChecks(
  env?: Readonly<Record<string, string | undefined>>,
  fetchImpl?: SmokeFetch,
): Promise<SmokeSummary>;
