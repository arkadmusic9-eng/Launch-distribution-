export interface R2ObjectBody {
  arrayBuffer(): Promise<ArrayBuffer>;
  size: number;
  httpMetadata?: { contentType?: string };
}

export interface R2BucketBinding {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    opts?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string): Promise<void>;
  list(opts?: { prefix?: string }): Promise<{ objects: Array<{ key: string; size: number }> }>;
}

export interface WorkerEnv {
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN: string;
  SOTA_MEDIA_BUCKET: R2BucketBinding;
  SOTA_SESSION_SECRET?: string;
  SOTA_PRIMARY_ADMIN_EMAIL?: string;
  SOTA_PRIMARY_ADMIN_PASSCODE?: string;
}

export interface CfContext {
  request: Request;
  env: WorkerEnv;
}

export type Role = 'primary_admin' | 'admin' | 'artist' | 'listener' | 'label';

export interface SafeUser {
  id: string;
  sota_id: string;
  email: string;
  phone: string;
  full_name: string;
  stage_name: string;
  role: Role;
  status: 'pending' | 'active' | 'suspended';
  bio: string;
  city: string;
  country: string;
  genre: string;
  avatar_url: string;
  birthday: string;
  verified: boolean;
  verification_comment: string;
  promo_code: string;
  permissions: Record<string, boolean>;
}
