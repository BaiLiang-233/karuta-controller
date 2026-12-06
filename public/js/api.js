/* 请求封装：所有 API 错误统一成 Error(message) */
async function request(url, options = {}) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error('无法连接本地服务，请确认 server.mjs 正在运行');
  }
  const type = res.headers.get('content-type') || '';
  let payload = null;
  if (type.includes('application/json')) {
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
  } else {
    payload = await res.text();
  }
  if (!res.ok) {
    const msg = payload && payload.error ? payload.error : `请求失败（${res.status}）`;
    throw new Error(msg);
  }
  return payload;
}

export const api = {
  getLibrary() {
    return request('/api/library');
  },
  saveLibrary(db) {
    return request('/api/library', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(db),
    });
  },
  upload(blob, filename) {
    return request('/api/media', {
      method: 'POST',
      headers: {
        'Content-Type': blob.type || 'application/octet-stream',
        'X-File-Name': encodeURIComponent(filename || 'file'),
      },
      body: blob,
    });
  },
};
