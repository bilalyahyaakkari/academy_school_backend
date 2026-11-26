import { z } from "zod";

const isoDate = z
  .string()
  .min(1, "Required")
  .refine((s) => !Number.isNaN(Date.parse(s)), "Invalid date");

const optionalString = z.preprocess(
  (v) => (typeof v === "string" ? v.trim() : v),
  z
    .string()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
);

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type LoginDto = z.infer<typeof loginSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(6).max(120),
});
export type ChangePasswordDto = z.infer<typeof changePasswordSchema>;

/** First month for a student who starts mid-month. */
export const firstMonthSchema = z.object({
  mode: z.enum(["FULL", "PRORATED", "MANUAL"]),
  /** The approved amount (required unless FULL). */
  amount: z.number().min(0).max(1_000_000).optional(),
}).refine((f) => f.mode === "FULL" || f.amount !== undefined, {
  message: "Enter the first month's amount",
  path: ["amount"],
});
export type FirstMonthDto = z.infer<typeof firstMonthSchema>;

export const studentSchema = z.object({
  fullName: z.string().min(2).max(120),
  dateOfBirth: isoDate,
  address: z.string().max(300).optional().nullable(),
  school: z.string().max(120).optional().nullable(),
  phoneNumber: optionalString,
  groupId: z.string().uuid().nullable().optional(),
  isActive: z.boolean().default(true),
  // Per-student override of the group's monthly fee. Null/omitted = inherit.
  monthlyFee: z.number().min(0).max(1_000_000).nullable().optional(),
  notes: optionalString,
  /** YYYY-MM-DD the student starts training (default: today). */
  trainingStartDate: isoDate.optional(),
  /** Create only: how to bill the first month when starting mid-month. */
  firstMonth: firstMonthSchema.optional(),
});
export type StudentDto = z.infer<typeof studentSchema>;

export const importStudentsSchema = z.object({
  students: z.array(studentSchema).min(1).max(2000),
});
export type ImportStudentsDto = z.infer<typeof importStudentsSchema>;

export const changeGroupSchema = z.object({
  groupId: z.string().uuid().nullable(),
});
export type ChangeGroupDto = z.infer<typeof changeGroupSchema>;

export const linkSiblingSchema = z.object({ siblingId: z.string().uuid() });

/** Link several students as one family at once (merges existing families). */
export const linkFamilySchema = z.object({
  studentIds: z.array(z.string().uuid()).min(2).max(20),
});
export type LinkFamilyDto = z.infer<typeof linkFamilySchema>;
export type LinkSiblingDto = z.infer<typeof linkSiblingSchema>;

export const bulkDeleteSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(2000),
});
export type BulkDeleteDto = z.infer<typeof bulkDeleteSchema>;

const scheduleSlot = z.object({
  day: z.enum([
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ]),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/),
});

export const groupSchema = z.object({
  name: z.string().min(2).max(80),
  minAge: z.number().int().min(0).max(120).nullable().optional(),
  maxAge: z.number().int().min(0).max(120).nullable().optional(),
  schedule: z.array(scheduleSlot).default([]),
  monthlyFee: z.number().min(0).max(1_000_000),
  maxCapacity: z.number().int().min(1).max(10_000).nullable().optional(),
  coachName: optionalString,
});
export type GroupDto = z.infer<typeof groupSchema>;

export const generateInvoicesSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
});

export const paymentUpdateSchema = z.object({
  status: z.enum(["PAID", "UNPAID", "PARTIAL"]),
  paidAmount: z.number().min(0).optional(),
  paymentMethod: z.enum(["CASH", "BANK_TRANSFER", "OTHER"]).nullable().optional(),
  notes: optionalString,
});
export type PaymentUpdateDto = z.infer<typeof paymentUpdateSchema>;

export const addPaymentSchema = z.object({
  // How much the parent is handing over right now (NOT the cumulative total).
  amount: z.number().positive().max(1_000_000),
  paymentMethod: z.enum(["CASH", "BANK_TRANSFER", "OTHER"]).optional(),
  // undefined = keep the invoice's note; "" = clear it; text = replace it.
  notes: z.string().max(1000).optional(),
});
export type AddPaymentDto = z.infer<typeof addPaymentSchema>;

// ---------- Monthly roster ----------

const yearMonth = {
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
};

export const rosterMonthSchema = z.object(yearMonth);

export const rosterAddSchema = z.object({
  ...yearMonth,
  studentIds: z.array(z.string().uuid()).min(1).max(2000),
});
export type RosterAddDto = z.infer<typeof rosterAddSchema>;

export const rosterRemoveSchema = z.object({
  ...yearMonth,
  studentId: z.string().uuid(),
});
export type RosterRemoveDto = z.infer<typeof rosterRemoveSchema>;

// ---------- Attendance ----------

export const attendanceSessionSchema = z.object({
  groupId: z.string().uuid(),
  /** YYYY-MM-DD. The day the checklist is for. */
  date: isoDate,
  notes: optionalString,
});
export type AttendanceSessionDto = z.infer<typeof attendanceSessionSchema>;

export const attendanceDaySaveSchema = z.object({
  groupId: z.string().uuid(),
  /** YYYY-MM-DD */
  date: isoDate,
  records: z
    .array(z.object({ studentId: z.string().uuid(), present: z.boolean() }))
    .max(2000),
  notes: optionalString,
});
export type AttendanceDaySaveDto = z.infer<typeof attendanceDaySaveSchema>;

export const attendanceSaveSchema = z.object({
  records: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        present: z.boolean(),
      }),
    )
    .max(2000),
  notes: optionalString,
});
export type AttendanceSaveDto = z.infer<typeof attendanceSaveSchema>;

export const uniformSchema = z.object({
  studentId: z.string().uuid(),
  size: z.string().trim().min(1).max(20),
  price: z.number().min(0).max(1_000_000),
  isPaid: z.boolean().default(false),
  /** Cumulative paid so far. Optional on input — derived if omitted. */
  paidAmount: z.number().min(0).max(1_000_000).optional(),
  isReceived: z.boolean().default(false),
  notes: optionalString,
});
export type UniformDto = z.infer<typeof uniformSchema>;

export const uniformAddPaymentSchema = z.object({
  amount: z.number().positive().max(1_000_000),
  paymentMethod: z.enum(["CASH", "BANK_TRANSFER", "OTHER"]).optional(),
});
export type UniformAddPaymentDto = z.infer<typeof uniformAddPaymentSchema>;

export const importUniformsSchema = z.object({
  uniforms: z.array(uniformSchema).min(1).max(2000),
});
export type ImportUniformsDto = z.infer<typeof importUniformsSchema>;

export const settingsSchema = z.object({
  academyName: z.string().min(1).max(80),
  defaultFee: z.number().min(0).max(1_000_000),
  whatsappCountry: z.string().regex(/^\d{1,4}$/),
  // Custom reminder template. Empty/null = use the built-in default.
  whatsappTemplate: z.string().max(2000).nullable().optional(),
  whatsappReceiptTemplate: z.string().max(2000).nullable().optional(),
  siblingDiscountType: z.enum(["NONE", "PERCENT", "FIXED"]).optional(),
  siblingDiscountValue: z.number().min(0).max(1_000_000).optional(),
}).refine(
  (s) => !(s.siblingDiscountType === "PERCENT" && (s.siblingDiscountValue ?? 0) > 100),
  { message: "A percentage discount can't be more than 100", path: ["siblingDiscountValue"] },
);
export type SettingsDto = z.infer<typeof settingsSchema>;

// ---------- Attendance: cancel a session ----------

export const attendanceCancelSchema = z.object({
  groupId: z.string().uuid(),
  date: isoDate,
  reason: optionalString,
});
export type AttendanceCancelDto = z.infer<typeof attendanceCancelSchema>;

// ---------- Trials ----------

export const trialSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phoneNumber: optionalString,
  dateOfBirth: isoDate.nullable().optional(),
  groupId: z.string().uuid().nullable().optional(),
  trialDate: isoDate,
  status: z.enum(["SCHEDULED", "ATTENDED", "NO_SHOW", "JOINED", "DECLINED"]).optional(),
  notes: optionalString,
});
export type TrialDto = z.infer<typeof trialSchema>;

export const trialStatusSchema = z.object({
  status: z.enum(["SCHEDULED", "ATTENDED", "NO_SHOW", "DECLINED"]),
});
export type TrialStatusDto = z.infer<typeof trialStatusSchema>;

/** Turning a trial into a student: what the student record still needs. */
export const trialConvertSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  dateOfBirth: isoDate,
  groupId: z.string().uuid().nullable().optional(),
  phoneNumber: optionalString,
  monthlyFee: z.number().min(0).max(1_000_000).nullable().optional(),
  trainingStartDate: isoDate.optional(),
  firstMonth: firstMonthSchema.optional(),
});
export type TrialConvertDto = z.infer<typeof trialConvertSchema>;

// ---------- Attendance: reschedule one session, guests ----------

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");

export const attendanceRescheduleSchema = z.object({
  groupId: z.string().uuid(),
  /** The session's original day (YYYY-MM-DD). */
  date: isoDate,
  newDate: isoDate,
  startTime: hm,
  endTime: hm,
});
export type AttendanceRescheduleDto = z.infer<typeof attendanceRescheduleSchema>;

export const attendanceGuestSchema = z.object({
  groupId: z.string().uuid(),
  /** The session's original day (YYYY-MM-DD). */
  date: isoDate,
  studentId: z.string().uuid(),
});
export type AttendanceGuestDto = z.infer<typeof attendanceGuestSchema>;

// ---------- Supplier orders (uniforms) ----------

export const supplierOrderPreviewSchema = z.object({
  uniformIds: z.array(z.string().uuid()).min(1).max(1000),
});
export type SupplierOrderPreviewDto = z.infer<typeof supplierOrderPreviewSchema>;

export const supplierOrderCreateSchema = z.object({
  uniformIds: z.array(z.string().uuid()).min(1).max(1000),
  notes: optionalString,
  /** Order requests that are already in an open order anyway. */
  allowReorder: z.boolean().optional(),
});
export type SupplierOrderCreateDto = z.infer<typeof supplierOrderCreateSchema>;

export const supplierReceiptSchema = z.object({
  receivedAt: isoDate.optional(),
  note: optionalString,
  lines: z
    .array(z.object({ size: z.string().trim().min(1).max(20), quantity: z.number().int().min(0).max(10_000) }))
    .min(1)
    .max(100),
});
export type SupplierReceiptDto = z.infer<typeof supplierReceiptSchema>;
