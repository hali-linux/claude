import { AwsConnector } from "./aws";
import { AzureConnector } from "./azure";
import { GcpConnector } from "./gcp";
import type { AccountDescriptor, AwsConfig, AwsSecret, AzureConfig, AzureSecret, CloudConnector, GcpConfig, GcpSecret } from "./types";

/**
 * 계정 정보 + 복호화된 자격증명으로 커넥터를 만든다.
 * 테스트에서는 setConnectorFactory로 가짜 커넥터를 주입해 수집 파이프라인 전체를 검증한다.
 */
export type ConnectorFactory = (account: AccountDescriptor, secret: unknown) => CloudConnector;

export const defaultConnectorFactory: ConnectorFactory = (account, secret) => {
  switch (account.provider) {
    case "AWS":
      return new AwsConnector(account.externalId, secret as AwsSecret, (account.config ?? {}) as AwsConfig);
    case "AZURE":
      return new AzureConnector(account.externalId, secret as AzureSecret, (account.config ?? {}) as AzureConfig);
    case "GCP":
      return new GcpConnector(account.externalId, secret as GcpSecret, (account.config ?? {}) as GcpConfig);
  }
};

const g = globalThis as unknown as { __mccConnectorFactory?: ConnectorFactory };

export function createConnector(account: AccountDescriptor, secret: unknown): CloudConnector {
  return (g.__mccConnectorFactory ?? defaultConnectorFactory)(account, secret);
}

/** 테스트 전용 */
export function setConnectorFactory(factory: ConnectorFactory | null) {
  g.__mccConnectorFactory = factory ?? undefined;
}
