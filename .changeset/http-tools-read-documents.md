---
'@bevel-software/platform-mcp-core': minor
'@bevel-software/platform-core-backend': minor
---

An http `.tool` can return a document as text. A tool whose `outputs` declare `format: document` answers with the text `read_file` gives for the file its call returned: the same extractors, limits and cache, the `[extracted text of …]` header and the `[page N]` / `[slide N]` / `[sheet: Name]` markers, for PDF, Word, PowerPoint, Excel and OpenDocument files. The response's file name, media type or first bytes say which kind it is. An image or other binary file answers with its one-line description, never its bytes. A tool that also declares `offset` and `limit` inputs reads a long file in parts, counted in characters as in `read_file` (they are never sent), and a file over 50 MB is refused, naming the limit. A tool without the declaration answers exactly as before. (`captureBinaryResponse` and `installBinaryResponses` in mcp-core keep one call's http response as bytes; `installDocumentResponses` in core-backend reads them; `McpService` takes `readDocumentResponse`.)
