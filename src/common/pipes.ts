import { BadRequestException, PipeTransform } from "@nestjs/common";

/** Parses a query value as an integer within [min, max], or throws 400. */
class BoundedIntPipe implements PipeTransform<unknown, number> {
  constructor(
    private readonly name: string,
    private readonly min: number,
    private readonly max: number,
  ) {}

  transform(value: unknown): number {
    // The global ValidationPipe (transform: true) may already have turned the
    // query string into a number, so accept both shapes.
    const n =
      typeof value === "number"
        ? value
        : typeof value === "string" && /^-?\d+$/.test(value.trim())
          ? Number(value)
          : NaN;
    if (!Number.isInteger(n) || n < this.min || n > this.max) {
      throw new BadRequestException(
        `${this.name} must be an integer between ${this.min} and ${this.max}`,
      );
    }
    return n;
  }
}

export const YearPipe = new BoundedIntPipe("year", 2000, 2100);
export const MonthPipe = new BoundedIntPipe("month", 1, 12);

/** Optional ISO date query value ("YYYY-MM-DD"); undefined when absent, 400 when malformed. */
export class OptionalDatePipe implements PipeTransform<unknown, string | undefined> {
  constructor(private readonly name: string) {}

  transform(value: unknown): string | undefined {
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
      throw new BadRequestException(`${this.name} must be a valid date`);
    }
    return value;
  }
}
