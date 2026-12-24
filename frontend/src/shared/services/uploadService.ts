import {
  getAccessToken,
  refreshAccessToken,
} from "@/shared/services/apiClient";
import { API_BASE_URL } from "@/shared/config/api";
import type { EventFormData } from "@/shared/types";
import type { ApiPositionImageResponse } from "@/shared/generated";

import type { components } from "@/shared/generated/api-types";

type UploadResponse = components["schemas"]["UploadResponse"];

interface UploadErrorResponse {
  detail?: string;
}

/** Told how much of the file has been sent, from 0 to 1; 1 once all of it has. */
export type UploadProgress = (sent: number) => void;

interface UploadRequest {
  method: "POST";
  headers: Record<string, string>;
  body: FormData;
}

function createUploadRequest(
  file: File,
  authentication: "session" | "none",
): UploadRequest {
  const form = new FormData();
  form.append("file", file);

  const headers: Record<string, string> = {};
  if (authentication === "session") {
    const token = getAccessToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  return {
    method: "POST",
    headers,
    body: form,
  };
}

/** `fetch` for an upload that also says how much of it has been sent, which fetch cannot. */
function fetchWithProgress(
  url: string,
  { method, headers, body }: UploadRequest,
  onProgress: UploadProgress,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(method, url);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = ({ lengthComputable, loaded, total }) => {
      if (lengthComputable && loaded < total) onProgress(loaded / total);
    };
    request.upload.onload = () => onProgress(1);
    request.onload = () => resolve(new Response(request.responseText, { status: request.status }));
    // What fetch throws when the server cannot be reached.
    request.onerror = () => reject(new TypeError("Failed to fetch"));
    request.send(body);
  });
}

async function getUploadErrorMessage(
  response: Response,
  failureLabel: string,
): Promise<string> {
  const body: UploadErrorResponse = await response.json().catch((err) => {
    console.error("Failed to parse file upload error response:", err);
    return {};
  });
  return body.detail || `${failureLabel} failed (${response.status})`;
}

async function requestFileUpload<T>(
  endpoint: string,
  file: File,
  failureLabel: string,
  authentication: "session" | "none" = "session",
  onProgress?: UploadProgress,
): Promise<T> {
  const url = `${API_BASE_URL}${endpoint}`;
  const send = () => {
    const request = createUploadRequest(file, authentication);
    return onProgress ? fetchWithProgress(url, request, onProgress) : fetch(url, request);
  };
  let response = await send();

  if (response.status === 401 && authentication === "session") {
    const refreshOutcome = await refreshAccessToken();
    if (refreshOutcome === "refreshed") {
      response = await send();
      if (response.status === 401) {
        throw new Error(`${failureLabel} failed: session expired`);
      }
    } else if (refreshOutcome === "rejected") {
      throw new Error(`${failureLabel} failed: session expired`);
    } else {
      throw new Error(`${failureLabel} failed: session temporarily unavailable`);
    }
  }

  if (!response.ok) {
    throw new Error(await getUploadErrorMessage(response, failureLabel));
  }

  return response.json() as Promise<T>;
}

async function uploadFile(endpoint: string, file: File): Promise<string> {
  const data = await requestFileUpload<UploadResponse>(endpoint, file, "Upload");
  return data.url;
}

export async function uploadEventImageUnsigned(file: File): Promise<string> {
  return uploadFile("/uploads/event-image", file);
}

export async function uploadAvatar(file: File): Promise<string> {
  return uploadFile("/uploads/avatar", file);
}

export async function uploadQRAsset(file: File): Promise<string> {
  return uploadFile("/uploads/qr-asset", file);
}

export async function uploadClaimProof(file: File): Promise<string> {
  return uploadFile("/uploads/claim-proof", file);
}

export async function parseEventImage(
  file: File,
  school: string,
  onProgress?: UploadProgress,
): Promise<EventFormData> {
  return requestFileUpload<EventFormData>(
    "/ai/parse-event-image?school=" + encodeURIComponent(school),
    file,
    "AI parsing",
    "none",
    onProgress,
  );
}

export async function parsePositionImage(
  file: File,
  school: string,
  onProgress?: UploadProgress,
): Promise<ApiPositionImageResponse> {
  return requestFileUpload<ApiPositionImageResponse>(
    "/ai/parse-position-image?school=" + encodeURIComponent(school),
    file,
    "AI parsing",
    "none",
    onProgress,
  );
}
