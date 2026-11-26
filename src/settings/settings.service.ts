import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { serialize } from "../common/serialize";
import type { SettingsDto } from "../common/schemas";
import { FeeService } from "../billing/fee.service";

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fees: FeeService,
  ) {}

  async get() {
    const settings = await this.prisma.settings.upsert({
      where: { id: "singleton" },
      create: {
        id: "singleton",
        academyName: "Academy",
        defaultFee: 0,
        whatsappCountry: "961",
      },
      update: {},
    });
    return serialize(settings);
  }

  async update(dto: SettingsDto) {
    // Build the data payload field-by-field. Critically: only touch
    // whatsappTemplate if the caller actually included it. Otherwise
    // saving the General form would wipe a custom template.
    const data: {
      academyName: string;
      defaultFee: number;
      whatsappCountry: string;
      whatsappTemplate?: string | null;
      whatsappReceiptTemplate?: string | null;
      siblingDiscountType?: "NONE" | "PERCENT" | "FIXED";
      siblingDiscountValue?: number;
    } = {
      academyName: dto.academyName,
      defaultFee: dto.defaultFee,
      whatsappCountry: dto.whatsappCountry,
    };

    if (dto.whatsappTemplate !== undefined) {
      // Empty/whitespace string → null (runtime falls back to default).
      data.whatsappTemplate =
        dto.whatsappTemplate && dto.whatsappTemplate.trim().length > 0
          ? dto.whatsappTemplate
          : null;
    }

    if (dto.whatsappReceiptTemplate !== undefined) {
      data.whatsappReceiptTemplate =
        dto.whatsappReceiptTemplate && dto.whatsappReceiptTemplate.trim().length > 0
          ? dto.whatsappReceiptTemplate
          : null;
    }
    if (dto.siblingDiscountType !== undefined) data.siblingDiscountType = dto.siblingDiscountType;
    if (dto.siblingDiscountValue !== undefined) data.siblingDiscountValue = dto.siblingDiscountValue;

    const before = await this.prisma.settings.findUnique({
      where: { id: "singleton" },
      select: { defaultFee: true, siblingDiscountType: true, siblingDiscountValue: true },
    });

    const settings = await this.prisma.settings.upsert({
      where: { id: "singleton" },
      create: { id: "singleton", ...data },
      update: data,
    });

    // Anything that changes prices → re-price untouched invoices from the
    // current month on (see FeeService). Saving the WhatsApp template alone
    // changes nothing here.
    const priceChanged =
      !before ||
      Number(before.defaultFee) !== Number(settings.defaultFee) ||
      before.siblingDiscountType !== settings.siblingDiscountType ||
      Number(before.siblingDiscountValue) !== Number(settings.siblingDiscountValue);
    if (priceChanged) await this.fees.repriceUnpaid();

    return serialize(settings);
  }
}
