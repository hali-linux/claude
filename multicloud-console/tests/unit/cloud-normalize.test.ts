import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { normalizeEc2Instance, normalizeBucket, parseAwsCostResponse } from "@/cloud/aws";
import { normalizeAzureVm, parseAzureCostResponse, parseUsageDate } from "@/cloud/azure";
import { BILLING_TABLE_RE, normalizeGcpInstance, parseBigQueryCostRows, signJwt, validateServiceAccountKey } from "@/cloud/gcp";
import { addDays, mapLimit, prepareData, sanitizeData, tagsFromList, tagsFromObject } from "@/cloud/util";

describe("민감 정보 정리 (sanitizeData)", () => {
  it("비밀번호·환경변수·사용자 데이터 키는 지우고 태그는 남긴다", () => {
    const out = sanitizeData({
      Name: "web-1",
      MasterUserPassword: "pw",
      UserData: "IyEvYmluL2Jhc2g=",
      Environment: { Variables: { DB_PASSWORD: "x" } },
      Tags: [{ Key: "password-rotation", Value: "on" }],
      labels: { secret: "label-value" },
      $metadata: { requestId: "r" },
      nested: [{ privateKey: "-----BEGIN" }],
    }) as Record<string, unknown>;
    expect(out.Name).toBe("web-1");
    expect(out.MasterUserPassword).toBe("[REDACTED]");
    expect(out.UserData).toBe("[REDACTED]");
    expect(out.Environment).toBe("[REDACTED]");
    expect(out.Tags).toEqual([{ Key: "password-rotation", Value: "on" }]);
    expect(out.labels).toEqual({ secret: "label-value" });
    expect(out.$metadata).toBeUndefined();
    expect((out.nested as Record<string, unknown>[])[0]!.privateKey).toBe("[REDACTED]");
  });

  it("64KB 를 넘는 데이터는 잘라서 저장한다", () => {
    const big = { small: 1, huge: "x".repeat(100_000) };
    const out = prepareData(big) as Record<string, unknown>;
    expect(out._truncated).toBe(true);
    expect(out.small).toBe(1);
    expect(out.huge).toBeUndefined();
  });
});

describe("유틸", () => {
  it("태그 변환", () => {
    expect(
      tagsFromList([
        { Key: "env", Value: "prod" },
        { Key: "", Value: "x" },
      ]),
    ).toEqual({ env: "prod" });
    expect(tagsFromObject({ team: "data", n: 1 })).toEqual({ team: "data", n: "1" });
  });
  it("addDays 는 월/연 경계를 넘는다", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("mapLimit 은 동시 실행 수를 제한하고 순서를 유지한다", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBe(2);
  });
});

describe("AWS", () => {
  it("EC2 인스턴스를 정규화한다", () => {
    const r = normalizeEc2Instance(
      {
        InstanceId: "i-0abc",
        InstanceType: "t3.micro",
        State: { Name: "running" },
        Placement: { AvailabilityZone: "ap-northeast-2a" },
        PrivateIpAddress: "10.0.0.5",
        Tags: [{ Key: "Name", Value: "web-1" }],
        LaunchTime: new Date("2026-01-01T00:00:00Z"),
      },
      "ap-northeast-2",
      "123456789012",
    );
    expect(r).toMatchObject({
      resourceType: "aws.ec2.instance",
      category: "COMPUTE",
      resourceId: "arn:aws:ec2:ap-northeast-2:123456789012:instance/i-0abc",
      name: "web-1",
      zone: "ap-northeast-2a",
      state: "running",
      instanceType: "t3.micro",
      privateIp: "10.0.0.5",
      publicIp: null,
      tags: { Name: "web-1" },
    });
  });
  it("S3 버킷은 전역 리소스로 정규화한다", () => {
    const r = normalizeBucket({ Name: "logs-bucket", CreationDate: new Date("2026-01-01T00:00:00Z") });
    expect(r.resourceId).toBe("arn:aws:s3:::logs-bucket");
    expect(r.category).toBe("STORAGE");
  });
  it("Cost Explorer 응답을 일별 행으로 바꾸고 0원/NoRegion 을 정리한다", () => {
    const rows = parseAwsCostResponse({
      ResultsByTime: [
        {
          TimePeriod: { Start: "2026-12-01", End: "2026-12-02" },
          Groups: [
            { Keys: ["Amazon EC2", "ap-northeast-2"], Metrics: { UnblendedCost: { Amount: "12.5", Unit: "USD" } } },
            { Keys: ["AWS Support", "NoRegion"], Metrics: { UnblendedCost: { Amount: "3", Unit: "USD" } } },
            { Keys: ["Amazon S3", "us-east-1"], Metrics: { UnblendedCost: { Amount: "0", Unit: "USD" } } },
          ],
        },
      ],
    });
    expect(rows).toEqual([
      { date: "2026-12-01", service: "Amazon EC2", region: "ap-northeast-2", currency: "USD", amount: 12.5 },
      { date: "2026-12-01", service: "AWS Support", region: "", currency: "USD", amount: 3 },
    ]);
  });
});

describe("Azure", () => {
  it("VM 의 전원 상태와 NIC/공인 IP 를 연결한다", () => {
    const nicId = "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/networkInterfaces/nic1";
    const pipId = "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/publicIPAddresses/pip1";
    const vm = {
      id: "/subscriptions/s/resourceGroups/RG/providers/Microsoft.Compute/virtualMachines/vm1",
      name: "vm1",
      type: "Microsoft.Compute/virtualMachines",
      location: "koreacentral",
      tags: { env: "prod" },
      properties: { hardwareProfile: { vmSize: "Standard_B2s" }, networkProfile: { networkInterfaces: [{ id: nicId }] } },
    };
    const nic = {
      id: nicId,
      name: "nic1",
      type: "x",
      properties: { ipConfigurations: [{ properties: { privateIPAddress: "10.1.0.4", publicIPAddress: { id: pipId } } }] },
    };
    const r = normalizeAzureVm(vm, "PowerState/deallocated", new Map([[nicId.toLowerCase(), nic]]), new Map([[pipId.toLowerCase(), "20.1.2.3"]]));
    expect(r).toMatchObject({
      resourceId: vm.id.toLowerCase(),
      state: "deallocated",
      instanceType: "Standard_B2s",
      privateIp: "10.1.0.4",
      publicIp: "20.1.2.3",
      region: "koreacentral",
      tags: { env: "prod" },
    });
  });
  it("Cost Management 응답(columns/rows)을 변환한다", () => {
    const rows = parseAzureCostResponse({
      properties: {
        columns: [
          { name: "Cost", type: "Number" },
          { name: "UsageDate", type: "Number" },
          { name: "ServiceName", type: "String" },
          { name: "ResourceLocation", type: "String" },
          { name: "Currency", type: "String" },
        ],
        rows: [
          [10.25, 20261201, "Virtual Machines", "KoreaCentral", "KRW"],
          [0, 20261201, "Storage", "koreacentral", "KRW"],
          [1.5, 20261202, "", "global", "KRW"],
        ],
      },
    });
    expect(rows).toEqual([
      { date: "2026-12-01", service: "Virtual Machines", region: "koreacentral", currency: "KRW", amount: 10.25 },
      { date: "2026-12-02", service: "기타", region: "", currency: "KRW", amount: 1.5 },
    ]);
  });
  it("UsageDate 형식", () => {
    expect(parseUsageDate(20261231)).toBe("2026-12-31");
    expect(parseUsageDate("2026-12-31T00:00:00")).toBe("2026-12-31");
    expect(parseUsageDate("garbage")).toBeNull();
  });
});

describe("GCP", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = {
    type: "service_account",
    project_id: "my-project-1",
    private_key_id: "kid1",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    client_email: "mcc@my-project-1.iam.gserviceaccount.com",
    token_uri: "https://oauth2.googleapis.com/token",
  };

  it("서비스 계정 키를 검증하고 token_uri 조작(SSRF)을 거부한다", () => {
    expect(validateServiceAccountKey(key).client_email).toBe(key.client_email);
    expect(() => validateServiceAccountKey({ ...key, token_uri: "http://169.254.169.254/" })).toThrow(/token_uri/);
    expect(() => validateServiceAccountKey({ ...key, type: "authorized_user" })).toThrow();
    expect(() => validateServiceAccountKey({ ...key, private_key: "nope" })).toThrow(/private_key/);
  });

  it("RS256 JWT 서명이 공개키로 검증된다", () => {
    const jwt = signJwt(validateServiceAccountKey(key), 1_800_000_000);
    const [h, c, sig] = jwt.split(".");
    const claims = JSON.parse(Buffer.from(c!, "base64url").toString());
    expect(claims).toMatchObject({ iss: key.client_email, aud: key.token_uri, iat: 1_800_000_000, exp: 1_800_003_600 });
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${c}`);
    expect(v.verify(publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
  });

  it("결제 내보내기 테이블 이름은 엄격히 검사한다 (SQL 인젝션 방지)", () => {
    expect(BILLING_TABLE_RE.test("my-project-1.billing.gcp_billing_export_v1_0123")).toBe(true);
    expect(BILLING_TABLE_RE.test("p.d.t`; DROP TABLE x; --")).toBe(false);
    expect(BILLING_TABLE_RE.test("my-project-1.billing")).toBe(false);
  });

  it("BigQuery 결과 행을 변환한다", () => {
    const rows = parseBigQueryCostRows({
      rows: [
        { f: [{ v: "2026-12-01" }, { v: "Compute Engine" }, { v: "asia-northeast3" }, { v: "USD" }, { v: "4.5" }] },
        { f: [{ v: "2026-12-01" }, { v: null }, { v: "" }, { v: "USD" }, { v: "0" }] },
        { f: [{ v: "bad-date" }, { v: "x" }, { v: "" }, { v: "USD" }, { v: "1" }] },
      ],
    });
    expect(rows).toEqual([{ date: "2026-12-01", service: "Compute Engine", region: "asia-northeast3", currency: "USD", amount: 4.5 }]);
  });

  it("VM 메타데이터 값(startup-script 등)은 저장하지 않는다", () => {
    const r = normalizeGcpInstance(
      {
        id: "111",
        name: "vm-a",
        zone: "https://www.googleapis.com/compute/v1/projects/p/zones/asia-northeast3-a",
        machineType: "zones/asia-northeast3-a/machineTypes/e2-medium",
        status: "TERMINATED",
        labels: { env: "dev" },
        networkInterfaces: [{ networkIP: "10.2.0.3", accessConfigs: [{ natIP: "34.1.2.3" }] }],
        metadata: { items: [{ key: "startup-script", value: "export TOKEN=secret" }] },
      },
      "my-project-1",
    );
    expect(r).toMatchObject({ region: "asia-northeast3", zone: "asia-northeast3-a", state: "stopped", instanceType: "e2-medium", publicIp: "34.1.2.3" });
    expect(JSON.stringify(r.data)).not.toContain("secret");
  });
});
