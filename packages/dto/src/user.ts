import { z } from 'zod';
import { isoDateSchema } from './common.js';

export const userSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string().max(64).nullable(),
  avatarUrl: z.string().url().nullable().optional(),
  createdAt: isoDateSchema,
});
export type User = z.infer<typeof userSchema>;

export const registerInputSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(64).optional(),
});
export type RegisterInput = z.infer<typeof registerInputSchema>;

export const loginInputSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

export const updateProfileInputSchema = z.object({
  displayName: z.string().trim().max(64).nullable().optional(),
  email: z.string().trim().toLowerCase().email().max(255).optional(),
});
export type UpdateProfileInput = z.infer<typeof updateProfileInputSchema>;

export const changePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;

export const authResponseSchema = z.object({
  user: userSchema,
  accessToken: z.string().optional(),
  refreshToken: z.string().optional(),
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

export const oidcStatusSchema = z.object({
  registrationEnabled: z.boolean().optional(),
  enabled: z.boolean(),
});
export type OidcStatus = z.infer<typeof oidcStatusSchema>;

export const oidcAccountSchema = z.object({
  enabled: z.boolean(),
  linked: z.boolean(),
  hasPassword: z.boolean(),
  emailSynthetic: z.boolean(),
});
export type OidcAccount = z.infer<typeof oidcAccountSchema>;

export const oidcMobileExchangeInputSchema = z.object({
  code: z.string().trim().min(16).max(256),
});
export type OidcMobileExchangeInput = z.infer<typeof oidcMobileExchangeInputSchema>;

export const accessTokenSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(64),
  tokenPrefix: z.string(),
  lastUsedAt: isoDateSchema.nullable(),
  expiresAt: isoDateSchema.nullable(),
  createdAt: isoDateSchema,
});
export type AccessTokenItem = z.infer<typeof accessTokenSchema>;

export const createAccessTokenInputSchema = z.object({
  name: z.string().trim().min(1).max(64),
  expiresInDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
});
export type CreateAccessTokenInput = z.infer<typeof createAccessTokenInputSchema>;

export const createAccessTokenResponseSchema = z.object({
  token: z.string(),
  item: accessTokenSchema,
});
export type CreateAccessTokenResponse = z.infer<typeof createAccessTokenResponseSchema>;
