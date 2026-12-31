import Foundation
import NIOCore
import NIOPosix
import NIOSSH

enum TeamLinkError: Error {
    case pin, closed, invalidGrant, occupied, timeout
}

private final class PinnedHost: NIOSSHClientServerAuthenticationDelegate {
    let endpoint: TeamEndpoint
    let completion: EventLoopPromise<String>

    init(_ endpoint: TeamEndpoint, _ completion: EventLoopPromise<String>) {
        self.endpoint = endpoint
        self.completion = completion
    }

    func validateHostKey(hostKey: NIOSSHPublicKey, validationCompletePromise: EventLoopPromise<Void>) {
        guard endpoint.matches(String(openSSHPublicKey: hostKey)) else {
            completion.fail(TeamLinkError.pin)
            validationCompletePromise.fail(TeamLinkError.pin)
            return
        }
        validationCompletePromise.succeed(())
    }
}

// Only accept a single, bounded bearer line. This channel is never exposed to WebKit.
private final class TeamGrantReader: ChannelInboundHandler {
    typealias InboundIn = SSHChannelData
    let completion: EventLoopPromise<String>
    var bytes = Data()
    init(_ completion: EventLoopPromise<String>) { self.completion = completion }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        let packet = unwrapInboundIn(data)
        guard packet.type == .channel, case let .byteBuffer(buffer) = packet.data,
              buffer.readableBytes <= 44 - bytes.count else {
            completion.fail(TeamLinkError.invalidGrant)
            context.close(promise: nil)
            return
        }
        bytes.append(contentsOf: buffer.readableBytesView)
        if bytes.count == 44 {
            let token = String(decoding: bytes.prefix(43), as: UTF8.self)
            if bytes.last == 10 && TeamEndpoint.validToken(token) {
                completion.succeed(token)
            } else { completion.fail(TeamLinkError.invalidGrant) }
            context.close(promise: nil)
        }
    }

    func channelInactive(context: ChannelHandlerContext) {
        completion.fail(TeamLinkError.invalidGrant)
    }
}

// Local and SSH peers share one NIO event loop. Propagate flow control in both directions.
private final class FromWeb: ChannelInboundHandler {
    typealias InboundIn = ByteBuffer
    let remote: Channel
    init(_ remote: Channel) { self.remote = remote }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        let packet = SSHChannelData(type: .channel, data: .byteBuffer(unwrapInboundIn(data)))
        remote.writeAndFlush(packet, promise: nil)
    }

    func channelWritabilityChanged(context: ChannelHandlerContext) {
        remote.setOption(ChannelOptions.autoRead, value: context.channel.isWritable).whenFailure { _ in }
    }
    func channelInactive(context: ChannelHandlerContext) { remote.close(promise: nil) }
    func errorCaught(context: ChannelHandlerContext, error: Error) { context.close(promise: nil) }
}

private final class ToWeb: ChannelInboundHandler {
    typealias InboundIn = SSHChannelData
    let local: Channel
    init(_ local: Channel) { self.local = local }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        let packet = unwrapInboundIn(data)
        guard packet.type == .channel, case let .byteBuffer(buffer) = packet.data else {
            context.close(promise: nil)
            return
        }
        local.writeAndFlush(buffer, promise: nil)
    }

    func channelWritabilityChanged(context: ChannelHandlerContext) {
        local.setOption(ChannelOptions.autoRead, value: context.channel.isWritable).whenFailure { _ in }
    }
    func channelInactive(context: ChannelHandlerContext) { local.close(promise: nil) }
    func errorCaught(context: ChannelHandlerContext, error: Error) { context.close(promise: nil) }
}

private func direct(_ transport: Channel, port: Int,
                    install: @escaping @Sendable (Channel) throws -> Void) throws -> EventLoopFuture<Channel> {
    let loop = transport.eventLoop
    let handler = try transport.pipeline.syncOperations.handler(type: NIOSSHHandler.self)
    let target = SSHChannelType.DirectTCPIP(targetHost: "127.0.0.1", targetPort: port,
                                           originatorAddress: try SocketAddress(ipAddress: "127.0.0.1", port: 0))
    let promise = loop.makePromise(of: Channel.self)
    handler.createChannel(promise, channelType: .directTCPIP(target)) { child, kind in
        loop.makeCompletedFuture {
            guard case .directTCPIP = kind else { throw TeamLinkError.closed }
            try install(child)
        }
    }
    return promise.futureResult
}

/// State is accessed only from the single NIO event loop. Keep the loopback
/// listener bound while reconnecting, so another app cannot inherit the web origin.
final class TeamTunnel: @unchecked Sendable {
    private static let group = MultiThreadedEventLoopGroup(numberOfThreads: 1)
    private let loop = TeamTunnel.group.next()
    private let endpoint: TeamEndpoint
    private var stopped = false
    private var listener: Channel?
    private var active: Channel?
    private var ready = false

    func probe() {
        loop.execute {
            guard self.ready, let channel = self.active, channel.isActive else { return }
            let result = self.loop.makePromise(of: String.self)
            let timeout = self.loop.scheduleTask(in: .seconds(8)) { result.fail(TeamLinkError.timeout) }
            result.futureResult.whenComplete { outcome in
                timeout.cancel()
                if case .failure = outcome { channel.close(promise: nil) }
            }
            do {
                try direct(channel, port: 1) { child in
                    try child.pipeline.syncOperations.addHandler(TeamGrantReader(result))
                }.whenFailure { result.fail($0) }
            } catch { result.fail(error) }
        }
    }


    init(_ endpoint: TeamEndpoint) { self.endpoint = endpoint }

    func stop() {
        loop.execute {
            self.stopped = true
            self.active?.close(promise: nil)
            self.listener?.close(promise: nil)
            self.active = nil
            self.listener = nil
        }
    }

    private func bind() -> EventLoopFuture<Void> {
        if listener?.isActive == true { return loop.makeSucceededVoidFuture() }
        return ServerBootstrap(group: loop)
            .childChannelInitializer { [weak self] web in
                guard let self, self.ready, let transport = self.active, transport.isActive else {
                    return web.eventLoop.makeFailedFuture(TeamLinkError.closed)
                }
                do {
                    return try direct(transport, port: self.endpoint.project) { stream in
                        try stream.pipeline.syncOperations.addHandler(ToWeb(web))
                        try web.pipeline.syncOperations.addHandler(FromWeb(stream))
                    }.map { _ in () }
                } catch { return web.eventLoop.makeFailedFuture(error) }
            }.bind(host: "127.0.0.1", port: endpoint.project).flatMapThrowing { socket in
                guard !self.stopped else {
                    socket.close(promise: nil)
                    throw TeamLinkError.closed
                }
                self.listener = socket
            }.flatMapErrorThrowing { _ in throw TeamLinkError.occupied }
    }

    func connect(password: String, pairing: Bool) async throws -> (String, Channel) {
        try await loop.flatSubmit { self.bind() }.get()
        let grant = loop.makePromise(of: String.self)
        let channel = try await ClientBootstrap(group: loop).connectTimeout(.seconds(10))
            .channelInitializer { channel in
                channel.eventLoop.makeCompletedFuture {
                    guard !self.stopped else { throw TeamLinkError.closed }
                    self.ready = false
                    self.active = channel
                    let config = SSHClientConfiguration(userAuthDelegate: SimplePasswordDelegate(username: "team", password: password),
                                                        serverAuthDelegate: PinnedHost(self.endpoint, grant))
                    let handler = NIOSSHHandler(role: .client(config), allocator: channel.allocator,
                                                inboundChildChannelInitializer: nil)
                    try channel.pipeline.syncOperations.addHandler(handler)
                }
            }.connect(host: endpoint.host, port: endpoint.ssh).flatMapErrorThrowing { error in
                grant.fail(error)
                throw error
            }.get()
        let deadline = loop.scheduleTask(in: .seconds(pairing ? 75 : 15)) { grant.fail(TeamLinkError.timeout) }
        defer { deadline.cancel() }
        channel.closeFuture.whenComplete { _ in grant.fail(TeamLinkError.closed) }
        do {
            loop.execute {
                do {
                    try direct(channel, port: 1) { child in
                        try child.pipeline.syncOperations.addHandler(TeamGrantReader(grant))
                    }.whenFailure { grant.fail($0) }
                } catch { grant.fail(error) }
            }
            let token = try await grant.futureResult.get()
            try await loop.submit {
                guard !self.stopped && channel.isActive else { throw TeamLinkError.closed }
                self.ready = true
            }.get()
            return (token, channel)
        } catch {
            channel.close(promise: nil)
            throw error
        }
    }
}
