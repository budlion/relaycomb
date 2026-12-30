"""Project-local retrieval scoring. Scores >= 0.4 are candidates, not facts."""
import re
import unicodedata

# Small offline bilingual bridge, also used for queries and records in different languages.
_GROUPS = (
    "离线|无网|断网|网络不可用|断开网络|offline|no network|without internet",
    "夜间|暗色|深色|黑暗模式|dark mode|dark theme|night mode",
    "浅色|亮色|light mode|light theme",
    "隐私|保密|敏感信息|个人资料|privacy|confidential|personal data",
    "登录|登陆|登入|身份验证|login|log in|sign in|authentication",
    "密码|口令|password|credentials",
    "卡顿|性能|流畅|延迟|掉帧|performance|latency|stutter",
    "无障碍|辅助功能|可访问性|accessibility|a11y",
    "字号|字体大小|文字大小|font size|text size",
    "主题色|主色|强调色|品牌色|accent color|primary color",
    "边距|留白|间距|内边距|padding|spacing|margin",
    "动画|动效|animation|motion",
    "重试|再试|重新尝试|retry|retries",
    "发布|上线|发版|部署|release|deploy|deployment",
    "回滚|回退|撤销变更|rollback|revert",
    "评审|审查|审核|review",
    "设计图|设计稿|视觉稿|效果图|mockup|mockups",
    "断点续读|继续阅读|恢复阅读|阅读进度|resume reading|reading progress",
)
_ALIASES = tuple(re.compile("|".join(re.escape(a) if not a.isascii() else
                                    r"(?<![a-z])" + re.escape(a) + r"(?![a-z])"
                                    for a in group.split("|"))) for group in _GROUPS)
_WORDS = re.compile(r"[a-z0-9]+|[\u3400-\u9fff]+")


def _features(text):
    words = set()
    for word in _WORDS.findall(text):
        if word.isascii() or len(word) == 1:
            words.add(word)
        else:
            words.update(word[i:i + 2] for i in range(len(word) - 1))
    return words, {i for i, pattern in enumerate(_ALIASES) if pattern.search(text)}


def _lexical(query, features, text):
    if not text:
        return 0.0
    if query == text:
        return 1.0
    words, concepts = features
    terms, topics = _features(text)
    overlap = len(words & terms)
    coverage = overlap / max(1, len(words))
    lexical = 0.55 * coverage + 0.45 * overlap / max(1, len(words | terms))
    semantic = len(concepts & topics) / max(1, len(concepts))
    return max(lexical, 0.68 * semantic + 0.32 * coverage)


def _normalize(text):
    return unicodedata.normalize("NFKC", text[:512]).casefold().strip()[:512]


def rank(query, texts):
    """Offline lexical and alias scores in input order."""
    query = _normalize(query)
    if not query:
        return [0.0 for _ in texts]
    features = _features(query)
    return [_lexical(query, features, _normalize(t)) for t in texts]
