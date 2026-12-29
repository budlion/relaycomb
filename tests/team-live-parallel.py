"""Opt-in real three-provider checkout integration. Synthetic JS, exactly one launch per CLI."""
import argparse
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import fs_team_parallel as parallel


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--allow-three-calls", action="store_true")
    mode.add_argument("--offline", action="store_true")
    options = parser.parse_args()
    barrier = threading.Barrier(3)
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        files = ["completed.js", "total.js", "percent.js"]
        for name in files:
            (root/name).write_text("module.exports = () => -1;\n")
        (root/"progress.test.js").write_text("""const test=require('node:test'), assert=require('node:assert/strict');
const done=require('./completed'), total=require('./total'), percent=require('./percent');
test('progress',()=>{
 for(const xs of [[],[true,false,true],[false],[true,true,true,false]]){
   assert.equal(done(xs),xs.filter(Boolean).length);
   assert.equal(total(xs),xs.length);
   assert.equal(percent(done(xs),total(xs)),xs.length?Math.round(xs.filter(Boolean).length*100/xs.length):0);
 }
});
""")
        parallel.bootstrap(root)
        spec = parallel.plan(root, " ".join(files))
        spec["goal"] = ("Implement the assigned file only as a CommonJS function using module.exports. "
                        "completed.js counts true values in a boolean array. total.js returns the array length. "
                        "percent.js takes (count,total) and returns Math.round(count*100/total), or zero for total zero.")
        original = parallel.agent
        starts, ends, state = {}, {}, {}
        def single(tool,*args):
            if tool in starts:
                raise ValueError("No second call")
            starts[tool] = time.monotonic()
            print(tool, "started", flush=True)
            try:
                if options.offline:
                    work, _, assigned, _ = args
                    barrier.wait(timeout=15)
                    implementations = {
                        "completed.js": "xs => xs.filter(Boolean).length",
                        "total.js": "xs => xs.length",
                        "percent.js": "(n,t) => t ? Math.round(n*100/t) : 0",
                    }
                    for name in assigned:
                        (work/name).write_text("module.exports = " + implementations[name] + ";\n")
                    return
                return original(tool,*args)
            finally:
                ends[tool] = time.monotonic()
                print(tool, "ended", round(ends[tool]-starts[tool],1), flush=True)
        tested = {}
        verify = parallel.verify_project
        def capture(check, *args):
            tested.update({name: (check/name).read_bytes() for name in spec["paths"]})
            return verify(check, *args)
        parallel.verify_project = capture
        parallel.agent = single
        try:
            parallel.develop(root,spec,threading.Event(),state.update)
        finally:
            parallel.agent = original
            parallel.verify_project = verify
            for row in state.get("lanes",[]):
                print(row["tool"],row["status"],row.get("message","")[:120])
        assert set(starts)==set(parallel.TOOLS) and max(starts.values()) < min(ends.values())
        assert state["exitCode"] == 0
        with zipfile.ZipFile(io.BytesIO(parallel.bundle(root,dict(spec,**state,status="passed",native=True)))) as z:
            assert sorted(z.namelist()) == sorted(["verification.json", "verified.patch"] +
                                                  ["project/" + name for name in spec["paths"]])
            for name in spec["paths"]:
                assert z.read("project/" + name) == tested[name], f"Export differs from verified file: {name}"
            for name in files:
                original_bytes = b"module.exports = () => -1;\n"
                assert tested[name] != original_bytes and (root/name).read_bytes() == original_bytes
            assert json.loads(z.read("verification.json"))["sourceSha256"] == state["sourceSha256"]
        print('PASS', 'offline substitutes' if options.offline else 'real providers',
              'simultaneous execution, JS integration, original untouched, verified ZIP')


if __name__ == '__main__':
    main()
