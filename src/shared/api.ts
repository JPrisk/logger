/** Public representations shared by the Worker and the command-line client. */
export const roles = ["admin", "reporting", "staff"] as const;
export type Role = (typeof roles)[number];

export interface User {
  id: number;
  name: string;
  email: string;
  role: Role;
  active: boolean;
}

export interface Identity {
  tenant: string;
  user: User;
}

export interface Session extends Identity {
  token: string;
  expires_at: string;
}

export interface Project {
  id: number;
  name: string;
}

export interface Comment {
  id: number;
  entry_id: number;
  author_id: number;
  author: string;
  text: string;
  created_at: string;
  updated_at: string;
}

export interface Entry {
  id: number;
  date: string;
  project_id: number;
  project: string;
  user_id: number;
  user: string;
  email: string;
  minutes: number;
  description: string;
  closed: boolean;
  created_at: string;
  updated_at: string;
  comments?: Comment[];
}

export interface Month {
  month: string;
  closed_by_id: number;
  closed_by: string;
  closed_at: string;
  entries: number;
  minutes: number;
}
