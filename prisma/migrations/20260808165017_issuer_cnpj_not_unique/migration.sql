-- DropIndex
DROP INDEX "issuers_cnpj_key";

-- CreateIndex
CREATE INDEX "issuers_cnpj_idx" ON "issuers"("cnpj");
