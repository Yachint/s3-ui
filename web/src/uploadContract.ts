export const UPLOAD_PATH = "/upload";
export const UPLOAD_LINK_LABEL = "Automated uploads";
export const UPLOAD_RESOURCES = ["/llms.txt", "/openapi.json", "/login"] as const;
export const UNICODE_FILENAME_EXAMPLE = "résumé.pdf → r%C3%A9sum%C3%A9.pdf";
export const RETRY_POLICY = {
  maximumRetries: 3,
  sequential: true,
  retryableField: "retryable",
} as const;

export function uploadExamples(base: string): { automatic: string; keyed: string; overwrite: string } {
  return {
    automatic: `curl --globoff --fail-with-body -sS -X POST "${base}/api/uploads" \\
  -H "Authorization: Bearer $FILES_API_KEY" \\
  -H "X-Filename: final-report.pdf" \\
  -H "Content-Type: application/pdf" \\
  --data-binary @final-report.pdf`,
    keyed: `curl --globoff --fail-with-body -sS -X PUT "${base}/api/objects/reports/final-report.pdf" \\
  -H "Authorization: Bearer $FILES_API_KEY" \\
  -H "Content-Type: application/pdf" \\
  --data-binary @final-report.pdf`,
    overwrite: `curl --globoff -sS -X PUT "${base}/api/objects/reports/A-K7M9Q2DX_final-report.pdf" \\
  -H "Authorization: Bearer $FILES_API_KEY" \\
  -H "Content-Type: application/pdf" \\
  -H "X-Allow-Overwrite: true" \\
  --data-binary @final-report.pdf`,
  };
}

export function copyLabel(copied: boolean): string {
  return copied ? "Copied" : "Copy";
}
