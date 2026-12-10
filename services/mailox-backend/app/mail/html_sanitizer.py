"""Email HTML sanitization, inline CID rewriting, and remote image blocking."""

from __future__ import annotations

import html
from html.parser import HTMLParser

import nh3

_CLEAN_CONTENT_TAGS: set[str] = {
    "script",
    "style",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "noscript",
    "form",
    "svg",
    "math",
}

_ALLOWED_TAGS: set[str] = {
    "a",
    "abbr",
    "acronym",
    "address",
    "b",
    "bdi",
    "bdo",
    "big",
    "blockquote",
    "br",
    "caption",
    "center",
    "cite",
    "code",
    "col",
    "colgroup",
    "dd",
    "del",
    "details",
    "dfn",
    "div",
    "dl",
    "dt",
    "em",
    "figcaption",
    "figure",
    "font",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "i",
    "img",
    "ins",
    "kbd",
    "li",
    "mark",
    "ol",
    "p",
    "pre",
    "q",
    "s",
    "samp",
    "small",
    "span",
    "strike",
    "strong",
    "sub",
    "summary",
    "sup",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "time",
    "tr",
    "tt",
    "u",
    "ul",
    "var",
    "wbr",
}

_COMMON_ATTRS: set[str] = {"dir", "lang", "title"}

_ALLOWED_ATTRIBUTES: dict[str, set[str]] = {
    "*": _COMMON_ATTRS,
    "a": {"href", "target"},
    "blockquote": {"cite"},
    "col": {"span", "width"},
    "colgroup": {"span", "width"},
    "font": {"color", "face", "size"},
    "img": {"src", "alt", "width", "height"},
    "ol": {"reversed", "start", "type"},
    "q": {"cite"},
    "table": {"align", "border", "cellpadding", "cellspacing", "width"},
    "td": {"align", "colspan", "headers", "height", "rowspan", "valign", "width"},
    "th": {"align", "colspan", "headers", "height", "rowspan", "scope", "valign", "width"},
    "time": {"datetime"},
    "tr": {"align", "valign"},
}

_ALLOWED_URL_SCHEMES: set[str] = {"http", "https", "mailto", "tel", "cid"}


def _normalize_cid_map(cid_url_map: dict[str, str] | None) -> dict[str, str]:
    if not cid_url_map:
        return {}
    normalized: dict[str, str] = {}
    for key, url in cid_url_map.items():
        if not key or not url:
            continue
        clean_key = key.strip().lstrip("<").rstrip(">").strip().lower()
        if clean_key:
            normalized[clean_key] = url.strip()
    return normalized


def _is_remote_url(value: str) -> bool:
    cleaned = "".join(value.split()).lower()
    return (
        cleaned.startswith("http://") or cleaned.startswith("https://") or cleaned.startswith("//")
    )


class _EmailImagePostProcessor(HTMLParser):
    """Rewrite `cid:` URLs and block external `<img>` sources in nh3-cleaned HTML."""

    def __init__(
        self,
        *,
        cid_map: dict[str, str],
        allow_remote_images: bool,
    ) -> None:
        super().__init__(convert_charrefs=False)
        self._cid_map = cid_map
        self._allow_remote_images = allow_remote_images
        self._chunks: list[str] = []
        self.has_remote_images = False

    def _emit_tag(
        self,
        tag: str,
        attrs: list[tuple[str, str | None]],
        *,
        self_closing: bool,
    ) -> None:
        lower_tag = tag.lower()
        out_attrs: list[tuple[str, str | None]] = []

        if lower_tag == "img":
            for name, value in attrs:
                lower_name = name.lower()
                if lower_name == "data-remote-src":
                    continue
                if lower_name != "src":
                    out_attrs.append((lower_name, value))
                    continue

                raw_src = (value or "").strip()
                if not raw_src:
                    continue

                if raw_src.lower().startswith("cid:"):
                    cid = raw_src[4:].strip().lstrip("<").rstrip(">").strip().lower()
                    mapped_url = self._cid_map.get(cid)
                    if mapped_url:
                        out_attrs.append(("src", mapped_url))
                    continue

                if _is_remote_url(raw_src):
                    self.has_remote_images = True
                    if self._allow_remote_images:
                        out_attrs.append(("src", raw_src))
                    else:
                        out_attrs.append(("data-remote-src", raw_src))
                    continue

                # Non-remote safe relative paths (e.g. rewritten /api/v1/mail/attachments/...)
                if raw_src.startswith("/"):
                    out_attrs.append(("src", raw_src))
        elif lower_tag == "a":
            has_target_blank = False
            for name, value in attrs:
                lower_name = name.lower()
                if lower_name == "target" and (value or "").strip().lower() == "_blank":
                    has_target_blank = True
                    out_attrs.append(("target", "_blank"))
                elif lower_name == "target":
                    continue
                else:
                    out_attrs.append((lower_name, value))
            if not has_target_blank and any(k == "href" for k, _ in out_attrs):
                out_attrs.append(("target", "_blank"))
        else:
            out_attrs = [(name.lower(), value) for name, value in attrs]

        rendered_attrs = ""
        for name, value in out_attrs:
            if value is None:
                rendered_attrs += f" {name}"
            else:
                escaped = html.escape(value, quote=True)
                rendered_attrs += f' {name}="{escaped}"'

        closing = " />" if self_closing else ">"
        self._chunks.append(f"<{lower_tag}{rendered_attrs}{closing}")

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._emit_tag(tag, attrs, self_closing=False)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._emit_tag(tag, attrs, self_closing=True)

    def handle_endtag(self, tag: str) -> None:
        self._chunks.append(f"</{tag.lower()}>")

    def handle_data(self, data: str) -> None:
        self._chunks.append(data)

    def handle_entityref(self, name: str) -> None:
        self._chunks.append(f"&{name};")

    def handle_charref(self, name: str) -> None:
        self._chunks.append(f"&#{name};")

    def get_html(self) -> str:
        return "".join(self._chunks)


def sanitize_email_html(
    raw_html: str,
    *,
    cid_url_map: dict[str, str] | None = None,
    allow_remote_images: bool = False,
) -> tuple[str, bool]:
    """Sanitize untrusted email HTML, rewrite `cid:` images, and block remote images.

    Returns `(sanitized_html, has_remote_images)`.
    """
    if not raw_html or not raw_html.strip():
        return "", False

    cleaned = nh3.clean(
        raw_html,
        tags=_ALLOWED_TAGS,
        clean_content_tags=_CLEAN_CONTENT_TAGS,
        attributes=_ALLOWED_ATTRIBUTES,
        url_schemes=_ALLOWED_URL_SCHEMES,
        link_rel="noopener noreferrer",
    )

    processor = _EmailImagePostProcessor(
        cid_map=_normalize_cid_map(cid_url_map),
        allow_remote_images=allow_remote_images,
    )
    processor.feed(cleaned)
    processor.close()
    return processor.get_html(), processor.has_remote_images
