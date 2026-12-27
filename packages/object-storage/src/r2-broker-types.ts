export type R2ParentCredentials = {
  schemaVersion: 1;
  apiToken: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export type R2Jurisdiction =
  | "default"
  | "eu"
  | "us"
  | "fedramp"
  | "fedramp-high";

export type R2BucketCredentials = {
  schemaVersion: 1;
  accountId: string;
  jurisdiction: R2Jurisdiction;
  accessKeyId: string;
  secretAccessKey: string;
};

export type R2TemporaryCredentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
};

export type R2CredentialPermission =
  | "object-read-only"
  | "object-read-write";

export type R2CredentialScope = {
  bucket: string;
  environmentPrefix: string;
  permission: R2CredentialPermission;
};

export type BrokerProcessRequest = {
  command: string;
  arguments: readonly string[];
  currentDirectory?: string;
  environment: Readonly<Record<string, string>>;
  inheritOutput: boolean;
};

export type BrokerProcessResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type BrokerProcessRunner = (
  request: BrokerProcessRequest,
) => Promise<BrokerProcessResult>;

export type R2CredentialBrokerInput = {
  accountId: string;
  bucketPrefix: string;
  command: string;
  commandArguments: readonly string[];
  helperCommand: string;
  parentCredentials: R2ParentCredentials;
  receiptPath: string;
  ttlSeconds: number;
  environment?: Readonly<Record<string, string | undefined>>;
};

export type R2CredentialBrokerDependencies = {
  fetch?: typeof fetch;
  now?: () => Date;
  randomSuffix?: () => string;
  runProcess: BrokerProcessRunner;
};

export type R2CredentialRecoveryInput = Pick<
  R2CredentialBrokerInput,
  "accountId" | "helperCommand" | "parentCredentials" | "receiptPath"
> & {
  guardCommand?: string;
  guardArguments?: readonly string[];
  environment?: Readonly<Record<string, string | undefined>>;
};

export type R2CredentialSessionInput = {
  accountId: string;
  command: string;
  commandArguments: readonly string[];
  currentDirectory?: string;
  parentCredentials: R2ParentCredentials;
  passEnvironment: readonly string[];
  scopes: readonly R2CredentialScope[];
  ttlSeconds: number;
  environment?: Readonly<Record<string, string | undefined>>;
};
