import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Response } from "express";

/**
 * Turns the Prisma errors a client can actually cause into proper 4xx answers
 * instead of a bare 500:
 *   P2025 record not found        → 404
 *   P2002 unique constraint       → 409 (e.g. a double-clicked create)
 *   P2003 foreign key constraint  → 400 (e.g. an id that doesn't exist)
 * Anything else is logged and reported as 500.
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PrismaExceptionFilter.name);

  catch(err: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const map: Record<string, [number, string]> = {
      P2025: [HttpStatus.NOT_FOUND, "Record not found"],
      P2002: [HttpStatus.CONFLICT, "This record already exists"],
      P2003: [HttpStatus.BAD_REQUEST, "A referenced record does not exist"],
    };
    const hit = map[err.code];
    if (!hit) {
      this.logger.error(`Unhandled Prisma error ${err.code}: ${err.message}`);
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        message: "Internal server error",
      });
      return;
    }
    const [statusCode, message] = hit;
    res.status(statusCode).json({ statusCode, message });
  }
}
