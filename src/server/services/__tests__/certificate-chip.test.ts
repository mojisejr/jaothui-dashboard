/** @jest-environment node */
import { createCertificateBypass } from "../certificate.service";
import { db } from "~/server/db";

jest.mock("~/server/db", () => ({
  db: {
    pedigree: { findUnique: jest.fn(async () => ({ tokenId: 42n })) },
    user: { findUnique: jest.fn(async () => ({})) },
    certificateApprover: { findMany: jest.fn(async () => [{}, {}, {}]) },
    certificate: { findUnique: jest.fn(async () => null) },
    $transaction: jest.fn(),
  },
}));

test.each([
  { name: "moved", locked: [] },
  { name: "reassigned", locked: [{ tokenId: 43n }] },
  { name: "unchanged", locked: [{ tokenId: 42n }] },
])(
  "checks the chip under lock before issuing a certificate ($name)",
  async ({ name, locked }) => {
    const tx = {
      $queryRaw: jest.fn(async () => locked),
      certificate: { create: jest.fn(async () => ({})), update: jest.fn() },
    };
    (db.$transaction as jest.Mock).mockImplementation(
      (run: (client: typeof tx) => Promise<unknown>) => run(tx),
    );
    const result = createCertificateBypass({
      microchip: "999000000004008",
      slipUrl: "test",
    });
    if (name === "unchanged") {
      await expect(result).resolves.toMatchObject({ success: true });
      expect(tx.certificate.create).toHaveBeenCalledTimes(1);
    } else {
      await expect(result).rejects.toMatchObject({ code: "CONFLICT" });
      expect(tx.certificate.create).not.toHaveBeenCalled();
    }
  },
);
