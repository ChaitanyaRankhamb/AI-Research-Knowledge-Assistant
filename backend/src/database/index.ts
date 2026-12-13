import type { UserRepository } from "../entities/user/userRepo";
import { mongoUserRepository } from "./mongo/user/userModelRepo";

// Bind active database adapters to domain repository interfaces at one boundary.
export const userRepo: UserRepository = mongoUserRepository;
