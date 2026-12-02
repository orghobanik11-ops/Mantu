# Mantu File Storage

## Current storage backend

A private Neon Object Storage bucket named `mantu-files` has been created on the Mantu main branch:

- Project: `bold-sky-58931013`
- Branch: `br-green-poetry-bif4ealm`
- Region: `ap-southeast-1`
- Bucket: `mantu-files`
- Access: `private`

Neon Free currently includes 5 GB of Object Storage per project. Keep this bucket private; user files must be served through authenticated access or short-lived presigned URLs. Source: https://neon.com/pricing

## Integration boundary

The bucket exists, but the Worker upload/download path is not live yet. Neon Object Storage uses branch-scoped S3 credentials. The Neon MCP connection exposes bucket management and presigned URL actions, but does not expose the branch S3 access key and secret to the Worker deployment. Do not invent or reuse database credentials as S3 credentials.

To complete Worker integration, retrieve the branch storage environment through the Neon CLI on a trusted local environment:

```bash
neon env pull
```

Then configure the Worker with:
- Secret `AWS_ACCESS_KEY_ID`
- Secret `AWS_SECRET_ACCESS_KEY`
- Variable `AWS_ENDPOINT_URL_S3`
- Variable `AWS_REGION`

Use the AWS S3 SDK with `forcePathStyle: true`. Never put S3 credentials in frontend variables, GitHub source, logs, or chat messages.

## Cloudflare R2 fallback

R2 was checked but is not enabled on the Cloudflare account; the API returned account error 10042 asking for activation in the Cloudflare Dashboard. Neon Object Storage is therefore the selected backend and no R2 bucket was created.
