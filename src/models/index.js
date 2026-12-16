import mongoose from 'mongoose';

const { Schema } = mongoose;

const InventoryReservationSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, required: true, index: true },
    productId: { type: String, required: true, index: true },
    productName: { type: String, default: '' },
    vendorEmail: { type: String, default: '', index: true },
    size: { type: String, default: 'Free Size' },
    qty: { type: Number, required: true, min: 1 },
    startDate: { type: String, required: true, index: true },
    endDate: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: ['HELD', 'RESERVED', 'RELEASED', 'CONSUMED', 'MAINTENANCE'],
      default: 'RESERVED',
      index: true,
    },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);
InventoryReservationSchema.index({ productId: 1, size: 1, status: 1, startDate: 1, endDate: 1 });

const RentalSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, required: true, index: true },
    customerEmail: { type: String, required: true, index: true },
    vendorEmail: { type: String, default: '', index: true },
    startDate: { type: String, required: true },
    endDate: { type: String, required: true, index: true },
    originalEndDate: { type: String, default: '' },
    gracePeriodHours: { type: Number, default: 6 },
    lateFeePerDay: { type: Number, default: 0 },
    lateFeeAccrued: { type: Number, default: 0 },
    extensionCount: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['UPCOMING', 'ACTIVE', 'DUE_TODAY', 'OVERDUE', 'RETURN_INITIATED', 'COMPLETED', 'CANCELLED'],
      default: 'UPCOMING',
      index: true,
    },
    activatedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const ReturnInspectionSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    returnId: { type: String, required: true, index: true },
    bookingId: { type: String, required: true, index: true },
    vendorEmail: { type: String, default: '', index: true },
    inspectorEmail: { type: String, required: true },
    checklist: {
      productReceived: { type: Boolean, default: false },
      correctProductVerified: { type: Boolean, default: false },
      sizeVariantVerified: { type: Boolean, default: false },
      goodCondition: { type: Boolean, default: false },
      fabricIntact: { type: Boolean, default: false },
      noStains: { type: Boolean, default: false },
      noTears: { type: Boolean, default: false },
      accessoriesComplete: { type: Boolean, default: false },
      partsComplete: { type: Boolean, default: false },
      noOtherDamage: { type: Boolean, default: false },
    },
    outcome: {
      type: String,
      enum: ['GOOD', 'DAMAGED', 'MISSING_ACCESSORIES', 'DISPUTED'],
      default: 'GOOD',
    },
    beforePhotos: { type: [String], default: [] },
    afterPhotos: { type: [String], default: [] },
    notes: { type: String, default: '' },
    recommendedDeduction: { type: Number, default: 0, min: 0 },
    approvedDeduction: { type: Number, default: 0, min: 0 },
    customerChallengeNote: { type: String, default: '' },
    status: {
      type: String,
      enum: ['PENDING', 'SUBMITTED', 'APPROVED', 'DISPUTED', 'RESOLVED'],
      default: 'SUBMITTED',
      index: true,
    },
  },
  { timestamps: true }
);

const DeliveryAssignmentSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, required: true, index: true },
    returnId: { type: String, default: '', index: true },
    taskType: { type: String, enum: ['FORWARD_DELIVERY', 'RETURN_PICKUP'], required: true, index: true },
    deliveryPartnerEmail: { type: String, default: 'delivery@stylezora.demo', index: true },
    vendorEmail: { type: String, default: '' },
    customerEmail: { type: String, default: '' },
    pickupAddress: { type: String, default: '' },
    dropAddress: { type: String, default: '' },
    otpRequired: { type: String, default: '' },
    otpVerified: { type: Boolean, default: false },
    podNote: { type: String, default: '' },
    podPhotos: { type: [String], default: [] },
    checklist: { type: Schema.Types.Mixed, default: {} },
    vendorAcknowledged: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ['ASSIGNED', 'ACCEPTED', 'PICKED_UP', 'OUT_FOR_DELIVERY', 'COMPLETED', 'FAILED'],
      default: 'ASSIGNED',
      index: true,
    },
  },
  { timestamps: true }
);

const RefundSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, required: true, index: true },
    customerEmail: { type: String, default: '', index: true },
    type: {
      type: String,
      enum: ['FULL', 'PARTIAL', 'SECURITY_DEPOSIT', 'CANCELLATION', 'VENDOR_REJECTION'],
      required: true,
    },
    gateway: { type: String, enum: ['razorpay', 'manual_upi', 'ledger'], default: 'ledger' },
    razorpayPaymentId: { type: String, default: '' },
    razorpayRefundId: { type: String, default: '', index: true },
    requestedAmount: { type: Number, required: true, min: 0 },
    deductionAmount: { type: Number, default: 0, min: 0 },
    refundedAmount: { type: Number, default: 0, min: 0 },
    reason: { type: String, default: '' },
    status: {
      type: String,
      enum: ['PENDING', 'INITIATED', 'PROCESSED', 'FAILED'],
      default: 'PENDING',
      index: true,
    },
    initiatedBy: { type: String, default: '' },
    processedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const NotificationSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    recipientEmail: { type: String, required: true, index: true },
    recipientRole: { type: String, enum: ['customer', 'vendor', 'delivery', 'admin'], required: true, index: true },
    type: { type: String, required: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    bookingId: { type: String, default: '', index: true },
    read: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);
NotificationSchema.index({ recipientEmail: 1, read: 1, createdAt: -1 });

const DisputeSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, required: true, index: true },
    returnId: { type: String, default: '' },
    inspectionId: { type: String, default: '' },
    raisedByEmail: { type: String, required: true },
    raisedByRole: { type: String, required: true },
    reason: { type: String, required: true },
    evidencePhotos: { type: [String], default: [] },
    claimedDeduction: { type: Number, default: 0 },
    approvedDeduction: { type: Number, default: 0 },
    resolutionNote: { type: String, default: '' },
    resolvedBy: { type: String, default: '' },
    status: { type: String, enum: ['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED'], default: 'OPEN', index: true },
  },
  { timestamps: true }
);

export const InventoryReservationModel =
  mongoose.models.InventoryReservation || mongoose.model('InventoryReservation', InventoryReservationSchema);
export const RentalModel = mongoose.models.Rental || mongoose.model('Rental', RentalSchema);
export const ReturnInspectionModel =
  mongoose.models.ReturnInspection || mongoose.model('ReturnInspection', ReturnInspectionSchema);
export const DeliveryAssignmentModel =
  mongoose.models.DeliveryAssignment || mongoose.model('DeliveryAssignment', DeliveryAssignmentSchema);
export const RefundModel = mongoose.models.Refund || mongoose.model('Refund', RefundSchema);
export const NotificationModel =
  mongoose.models.Notification || mongoose.model('Notification', NotificationSchema);
export const DisputeModel = mongoose.models.Dispute || mongoose.model('Dispute', DisputeSchema);

export async function ensureMarketplaceIndexes() {
  if (mongoose.connection.readyState !== 1) return;
  await Promise.all([
    InventoryReservationModel.createIndexes().catch(() => {}),
    RentalModel.createIndexes().catch(() => {}),
    ReturnInspectionModel.createIndexes().catch(() => {}),
    DeliveryAssignmentModel.createIndexes().catch(() => {}),
    RefundModel.createIndexes().catch(() => {}),
    NotificationModel.createIndexes().catch(() => {}),
    DisputeModel.createIndexes().catch(() => {}),
  ]);
}
