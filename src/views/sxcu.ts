/** ShareX custom uploader configs. The token is a literal placeholder unless the caller passes the real one. */
export function buildSxcu(kind: "files" | "links", o: { publicBase: string; token: string }): string {
  const host = new URL(o.publicBase).host;
  const config =
    kind === "files"
      ? {
          Version: "17.0.0",
          Name: host,
          DestinationType: "ImageUploader, TextUploader, FileUploader",
          RequestMethod: "POST",
          RequestURL: `${o.publicBase}/api/upload`,
          Headers: { authorization: o.token, "X-Filename": "{filename}" },
          Body: "Binary",
          URL: "{json:files[0].url}",
        }
      : {
          Version: "17.0.0",
          Name: `${host} links`,
          DestinationType: "URLShortener",
          RequestMethod: "POST",
          RequestURL: `${o.publicBase}/api/user/urls`,
          Headers: { authorization: o.token },
          Body: "JSON",
          Data: '{"destination":"{input}"}',
          URL: "{json:url}",
        };
  return JSON.stringify(config, null, 2);
}
