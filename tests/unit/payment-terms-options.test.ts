/**
 * BR-04 (bidding redesign, G3, AC 7.15): the create form offers the app's five payment options and maps
 * each to the value the backend uses. `daily` and `end-of-job` leave the OFFERED list only: a request that
 * already holds one still reads everywhere.
 */
import { describe, it, expect } from "vitest";
import { draftToCreateRequest } from "@/lib/api/app-adapters";
import { paymentTermsLabel } from "@/lib/contract/labels";
import {
  PAYMENT_TERMS,
  defaultOperatorDetails,
  defaultPreferences,
  defaultProjectDetails,
  type EquipmentItem,
  type PaymentTerm,
  type RfqRequestPayload,
} from "@/lib/contract";

const item: EquipmentItem = {
  id: "i1",
  rawLabel: "excavator",
  rawSize: null,
  ref: { categoryId: "cat", subcategoryId: "sub", measurementId: "cap" },
  verdict: "confident",
  resolved: true,
  removed: false,
  quantity: 1,
  operatorNeeded: "yes",
  operator: defaultOperatorDetails(),
  fuelType: "diesel",
  additionalNotes: "",
  deliveryOverride: null,
  returnOverride: null,
  fuelResponsibilityOverride: null,
};

const sentFor = (terms: PaymentTerm) => {
  const preferences = defaultPreferences();
  preferences.payment.terms = terms;
  const draft: RfqRequestPayload = { project: defaultProjectDetails(), items: [item], preferences };
  return draftToCreateRequest(draft, "46").paymentTerms;
};

describe("payment terms offered on the create form", () => {
  it("Given a renter opens Payment terms, Then they see upfront, net 0, net 30, net 60, net 90", () => {
    expect(PAYMENT_TERMS).toEqual(["upfront", "net-0", "net-30", "net-60", "net-90"]);
  });

  it("Given the pick list, Then daily and end of job are not offered", () => {
    expect(PAYMENT_TERMS).not.toContain("daily");
    expect(PAYMENT_TERMS).not.toContain("end-of-job");
  });
});

describe("each offered term is sent as the value the app uses", () => {
  const expected: Array<[PaymentTerm, string]> = [
    ["upfront", "upfront"],
    ["net-0", "net_0"],
    ["net-30", "net_30"],
    ["net-60", "net_60"],
    ["net-90", "net_90"],
  ];
  it.each(expected)("Given %s is picked, Then the request carries %s", (term, backend) => {
    expect(sentFor(term)).toBe(backend);
  });

  it("Given a draft still holds a retired term, Then it still maps", () => {
    expect(sentFor("daily")).toBe("per_day");
    expect(sentFor("end-of-job")).toBe("end_of_job");
  });
});

describe("an existing request keeps its label everywhere it is read", () => {
  it.each([
    ["per_day", "Per day"],
    ["end_of_job", "End of job"],
    ["net_0", "Net 0"],
    ["net_90", "Net 90 days"],
  ])("Given the stored value %s, Then it reads %s", (stored, en) => {
    expect(paymentTermsLabel(stored, (e) => e)).toBe(en);
  });
});
