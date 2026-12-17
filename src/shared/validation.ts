import { z } from "zod";
import { roles } from "./api.ts";
import { isDate } from "./period.ts";

const id = z.int().positive();
const characters = (max: number) =>
  z.string().refine((s) => [...s].length <= max, `Use at most ${max} characters.`);

const name = (max: number) =>
  z.string().trim().min(1).regex(/^[^\p{Cc}]+$/u, "Use printable characters.").pipe(characters(max));

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const password = z.string().min(1).refine(
  (value) => new TextEncoder().encode(value).length <= 72,
  "Passwords cannot exceed 72 bytes.",
);
const newPassword = password.refine(
  (value) => [...value].length >= 12,
  "Use at least 12 characters for the password.",
);

const changed = (values: object) => Object.keys(values).length > 0;
const emptyMessage = "Provide at least one field to update.";

export const loginForm = z.object({
  tenant: z.string().trim().toLowerCase().min(1).max(50),
  email,
  password,
});

export const tenantForm = z.object({
  slug: z.string().trim().toLowerCase().max(50).regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    "Use letters, digits and separating hyphens.",
  ),
  name: name(120),
  admin: name(120),
  email,
  password: newPassword,
});

export const newUser = z.object({ name: name(120), email, role: z.enum(roles), password: newPassword });
export const editUser = newUser.partial().extend({ active: z.boolean().optional() })
  .refine(changed, emptyMessage);
export const projectForm = z.object({ name: name(160) });
export const commentForm = z.object({
  text: characters(4000).refine((s) => s.trim() !== "", "Comment text cannot be empty."),
});

const entryFields = z.object({
  project_id: id,
  user_id: id.optional(),
  date: z.string().refine(isDate, "Use a valid YYYY-MM-DD date."),
  minutes: z.int().min(1).max(1440),
  description: characters(2000).optional(),
});

export const newEntry = entryFields.extend({ comment: characters(4000).optional() });
export const editEntry = entryFields.partial().extend({
  description: characters(2000).nullish().transform((v) => v === null ? "" : v),
}).refine(changed, emptyMessage);
