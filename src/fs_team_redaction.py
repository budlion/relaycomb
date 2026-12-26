"""Limit diagnostics to operational evidence; never keep raw CLI transcripts."""
import re


def redact(text):
    text = re.sub(r"\x1b\[[\d;]*[a-zA-Z]", "", text)
    text = re.sub(r"-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)", "[redacted]", text)
    text = re.sub(r"(?i)(?:bearer\s+|gh[pousr]_|github_pat_|sk-)[\w./+=-]+", "[redacted]", text)
    text = re.sub(r"""(?i)(?:token|secret|password|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*[^\n]+""", "[redacted]", text)
    text = re.sub(r"(?i)https?://[^/\s]+@", "https://[redacted]@", text)
    return re.sub(r"/Users/[^/\s]+", "~", text)


def classify(text):
    for kind, pattern in (("auth","授权|登录|401"),("quota","限流|429"),("network","网络|连接"),
                          ("timeout","超时"),("stopped","已停止"),("conflict","冲突|基线|提交已变化"),
                          ("scope","越界|链接|范围"),("build","构建|未安装"),("test","验证失败|测试|复测"),
                          ("output","格式|返回|未产生|差异")):
        if re.search(pattern, text):
            return kind
    return "unknown"
