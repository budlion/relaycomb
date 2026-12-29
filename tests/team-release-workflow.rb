# Exercise the shipped workflow with a temporary JS project, no network or real GitHub credentials.
require 'yaml'
require 'tmpdir'
require 'fileutils'

jobs = YAML.load_file(File.expand_path('../ui/team/relaycomb-release.yml', __dir__)).fetch('jobs')
verify = jobs.fetch('verify')
publish = jobs.fetch('publish-release')
raise unless publish.fetch('needs') == 'verify' && verify.fetch('if') == "github.ref_type == 'tag'"
steps = verify.fetch('steps').select { |s| s['run'] } + publish.fetch('steps').select { |s| s['run'] }
raise unless steps.map { |step| step.fetch('name') } == %w[Build Test Publish]
Dir.mktmpdir do |dir|
  Dir.chdir(dir) do
    Dir.mkdir('scripts')
    File.write('app.js', "module.exports = 42\n")
    File.write('scripts/release-build.sh', "mkdir -p dist && cp app.js dist/\n")
    File.write('scripts/release-test.sh', %q(node -e "require('assert').strictEqual(require('./dist/app.js'), 42)"))
    File.write('gh', <<~SH)
      #!/bin/bash
      set -eu
      test "$*" = "release create v1 release.tar.gz --repo demo/demo --verify-tag --generate-notes"
      tar -tf release.tar.gz | grep -q app.js
      touch receipt
    SH
    FileUtils.chmod(0755, 'gh')
    env = { 'GITHUB_REF_NAME' => 'v1', 'GITHUB_REPOSITORY' => 'demo/demo',
            'PATH' => dir + ':' + ENV.fetch('PATH'), 'GH_TOKEN' => nil, 'GITHUB_TOKEN' => nil }
    run = -> { steps.all? { |step| system(env, '/bin/bash', '-eo', 'pipefail', '-c', step.fetch('run')) } }
    raise unless run.call && File.file?('receipt')
    File.delete('receipt')
    File.write('scripts/release-test.sh', "exit 1\n")
    raise if run.call || File.exist?('receipt')
    File.write('scripts/release-build.sh', "exit 1\n")
    File.write('scripts/release-test.sh', "touch ran-test\n")
    raise if run.call || File.exist?('ran-test') || File.exist?('receipt')
    puts 'PASS build, test and publish with a stub CLI, blocked on build or test failure'
  end
end
