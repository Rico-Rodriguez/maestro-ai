import Accelerate
import AVFoundation
import Capacitor
import CoreAudioKit
import CoreMIDI
import QuartzCore
import UIKit
import WebKit

enum MaestroAudioSession {
    private static var appliedRecording: Bool?
    private(set) static var isRecording: Bool = false

    static func apply(recording: Bool, force: Bool = false) throws {
        if !force, appliedRecording == recording { return }
        let session = AVAudioSession.sharedInstance()
        if recording {
            do {
                try session.setCategory(
                    .playAndRecord,
                    mode: .measurement,
                    options: [.defaultToSpeaker, .allowBluetoothA2DP, .mixWithOthers]
                )
            } catch {
                try session.setCategory(
                    .playAndRecord,
                    mode: .default,
                    options: [.defaultToSpeaker, .allowBluetoothA2DP, .mixWithOthers]
                )
            }
        } else {
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        }
        // A short hardware buffer keeps the piano close to the finger.
        // A device that rejects it still keeps the playback category.
        // Only the first activation asks for it. Repeating setActive on a
        // tap blocks the main thread and freezes every button.
        if appliedRecording == nil {
            do {
                try session.setPreferredSampleRate(48_000)
                try session.setPreferredIOBufferDuration(0.005)
            } catch {}
        }
        try session.setActive(true)
        // A piano can expose a silent USB audio input alongside its MIDI port.
        if recording, session.currentRoute.inputs.contains(where: { $0.portType == .usbAudio }),
           let microphone = session.availableInputs?.first(where: { $0.portType == .builtInMic }) {
            try session.setPreferredInput(microphone)
        }
        appliedRecording = recording
        isRecording = recording
    }
}

final class NativeMicEngine {
    private let analysisQueue = DispatchQueue(label: "com.rico.maestroai.pitch", qos: .userInteractive)
    private let analyzer = NativePianoAnalyzer()
    private var engine: AVAudioEngine?
    private var silentMixer: AVAudioMixerNode?
    private var rollingBuffer: [Float] = []
    private var lastEmitTime: CFTimeInterval = 0
    private var configObserver: NSObjectProtocol?
    private var active = false
    var isActive: Bool { active }
    var onFrame: ((Double, Double, Double, Int?, [Int]) -> Void)?

    func start(completion: @escaping (Error?) -> Void) {
        let onPermission: (Bool) -> Void = { [weak self] granted in
            guard granted else {
                let error = NSError(
                    domain: "MaestroAudio",
                    code: 1,
                    userInfo: [NSLocalizedDescriptionKey: "Microphone permission denied"]
                )
                DispatchQueue.main.async {
                    completion(error)
                }
                return
            }
            DispatchQueue.main.async {
                guard let self else { return }
                self.stopEngineOnly()
                self.removeConfigObserver()
                self.active = true
                do {
                    try MaestroAudioSession.apply(recording: true, force: true)
                    try self.startAudioEngine()
                    completion(nil)
                } catch {
                    self.active = false
                    self.removeConfigObserver()
                    self.stopEngineOnly()
                    try? MaestroAudioSession.apply(recording: false, force: true)
                    completion(error)
                }
            }
        }

        if #available(iOS 17.0, *) {
            AVAudioApplication.requestRecordPermission(completionHandler: onPermission)
        } else {
            AVAudioSession.sharedInstance().requestRecordPermission(onPermission)
        }
    }

    func stop() {
        active = false
        removeConfigObserver()
        stopEngineOnly()
        analysisQueue.async { [weak self] in
            self?.analyzer.reset()
        }
        try? MaestroAudioSession.apply(recording: false, force: true)
    }

    private func startAudioEngine() throws {
        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let format = inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0 && format.channelCount > 0 else {
            throw NSError(
                domain: "MaestroAudio",
                code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Audio input unavailable"]
            )
        }

        analysisQueue.async { [weak self] in
            self?.rollingBuffer.removeAll(keepingCapacity: true)
            self?.lastEmitTime = 0
            self?.analyzer.reset()
        }

        let silentMixer = AVAudioMixerNode()
        silentMixer.outputVolume = 0
        engine.attach(silentMixer)
        engine.connect(inputNode, to: silentMixer, format: format)
        engine.connect(silentMixer, to: engine.mainMixerNode, format: format)
        self.silentMixer = silentMixer

        let sampleRate = Double(format.sampleRate)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self else { return }
            let frameCount = Int(buffer.frameLength)
            guard frameCount > 0, let channelData = buffer.floatChannelData else { return }
            let channelCount = Int(buffer.format.channelCount)
            var samples = [Float](repeating: 0, count: frameCount)
            if channelCount <= 1 {
                let src = channelData[0]
                for i in 0..<frameCount {
                    samples[i] = src[i]
                }
            } else {
                let scale = 1.0 / Float(channelCount)
                for c in 0..<channelCount {
                    let src = channelData[c]
                    for i in 0..<frameCount {
                        samples[i] += src[i] * scale
                    }
                }
            }
            self.analysisQueue.async { [weak self] in
                self?.processSamples(samples, sampleRate: sampleRate)
            }
        }

        configObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: engine,
            queue: .main
        ) { [weak self] _ in
            guard let self, self.active else { return }
            self.stopEngineOnly()
            self.removeConfigObserver()
            do {
                try MaestroAudioSession.apply(recording: true, force: true)
                try self.startAudioEngine()
            } catch {
                self.active = false
                self.stopEngineOnly()
            }
        }

        self.engine = engine
        engine.prepare()
        try engine.start()
    }

    private func processSamples(_ samples: [Float], sampleRate: Double) {
        rollingBuffer.append(contentsOf: samples)
        if rollingBuffer.count > 4096 {
            rollingBuffer.removeFirst(rollingBuffer.count - 4096)
        }
        guard rollingBuffer.count >= 2048 else { return }
        let now = CACurrentMediaTime()
        guard now - lastEmitTime >= 0.020 else { return }
        lastEmitTime = now
        let result = analyzer.analyze(samples: rollingBuffer, sampleRate: sampleRate, nowMs: now * 1000.0)
        DispatchQueue.main.async { [weak self] in
            guard let self, self.active else { return }
            self.onFrame?(result.rms, result.freq, result.clarity, result.topMidi, result.candidates)
        }
    }

    private func stopEngineOnly() {
        guard let engine else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        engine.reset()
        self.silentMixer = nil
        self.engine = nil
    }

    private func removeConfigObserver() {
        if let observer = configObserver {
            NotificationCenter.default.removeObserver(observer)
            configObserver = nil
        }
    }
}

private final class NativePianoAnalyzer {
    struct FrameResult {
        let rms: Double
        let freq: Double
        let clarity: Double
        let topMidi: Int?
        let candidates: [Int]
    }

    private let spectralN = 4096
    private let spectralWindowN = 2048
    private let spectralHalfN = 2048
    private let spectralLog2N: vDSP_Length = 12
    private let fastAutocorrN = 4096
    private let fastAutocorrHalfN = 2048
    private let fastAutocorrLog2N: vDSP_Length = 12
    private let autocorrN = 8192
    private let autocorrHalfN = 4096
    private let autocorrLog2N: vDSP_Length = 13

    private let minEnvelopeRms = 0.0012
    private let minPianoFreq = 27.0
    private let maxPianoFreq = 4250.0
    private let minMpmClarity = 0.65
    private let adaptiveMpmStrongClarity = 0.72
    private let adaptiveMpmLowBassHz = 140.0
    private let mpmKeyThreshold = 0.85

    private let minSpectralMidi = 36
    private let maxSpectralMidi = 96
    private let midiCount = 61
    private let harmonicWeights: [Double] = [1.0, 0.85, 0.60, 0.35]
    private let absMinScore = 0.0018
    private let minFlux = 0.0012
    private let noiseFloorMult = 3.8
    private let fluxBaselineRatio = 0.65
    private let onsetCooldownMs = 150.0
    private let baselineHistoryFrames = 3
    private let maxOnsetsPerFrame = 2

    private let fftSetupSpectral: FFTSetup?
    private let fftSetupFastAutocorr: FFTSetup?
    private let fftSetupAutocorr: FFTSetup?

    private let midiFreqs: [Double]
    private var hannWindow: [Float]
    private var spectralWindowed: [Float]
    private var spectralReal: [Float]
    private var spectralImag: [Float]
    private var mag: [Float]
    private var bandScratch: [Float]

    private var autocorrInput: [Float]
    private var autocorrReal: [Float]
    private var autocorrImag: [Float]
    private var autocorrOutput: [Float]
    private var nsdf: [Double]

    private var scores: [Double]
    private var f1Energy: [Double]
    private var flux: [Double]
    private var scoreHistory: [[Double]]
    private var historyIndex = 0
    private var lastOnsetMs: [Double]
    private var isRawCandidate: [Bool]

    init() {
        fftSetupSpectral = vDSP_create_fftsetup(spectralLog2N, FFTRadix(kFFTRadix2))
        fftSetupFastAutocorr = vDSP_create_fftsetup(fastAutocorrLog2N, FFTRadix(kFFTRadix2))
        fftSetupAutocorr = vDSP_create_fftsetup(autocorrLog2N, FFTRadix(kFFTRadix2))

        let baseMidi = minSpectralMidi
        let mCount = midiCount
        let winN = spectralWindowN
        let winDenom = Double(winN - 1)
        let histFrames = baselineHistoryFrames

        midiFreqs = (0..<mCount).map { idx in
            440.0 * pow(2.0, Double(baseMidi + idx - 69) / 12.0)
        }
        hannWindow = (0..<winN).map { i in
            Float(0.5 * (1.0 - cos((2.0 * Double.pi * Double(i)) / winDenom)))
        }
        spectralWindowed = [Float](repeating: 0, count: spectralN)
        spectralReal = [Float](repeating: 0, count: spectralHalfN)
        spectralImag = [Float](repeating: 0, count: spectralHalfN)
        mag = [Float](repeating: 0, count: spectralHalfN + 1)
        bandScratch = [Float](repeating: 0, count: spectralHalfN + 1)

        autocorrInput = [Float](repeating: 0, count: autocorrN)
        autocorrReal = [Float](repeating: 0, count: autocorrHalfN)
        autocorrImag = [Float](repeating: 0, count: autocorrHalfN)
        autocorrOutput = [Float](repeating: 0, count: autocorrN)
        nsdf = [Double](repeating: 0, count: spectralN)

        scores = [Double](repeating: 0, count: mCount)
        f1Energy = [Double](repeating: 0, count: mCount)
        flux = [Double](repeating: 0, count: mCount)
        scoreHistory = (0..<histFrames).map { _ in [Double](repeating: 0, count: mCount) }
        lastOnsetMs = [Double](repeating: -Double.infinity, count: mCount)
        isRawCandidate = [Bool](repeating: false, count: mCount)
    }

    deinit {
        if let setup = fftSetupSpectral {
            vDSP_destroy_fftsetup(setup)
        }
        if let setup = fftSetupFastAutocorr {
            vDSP_destroy_fftsetup(setup)
        }
        if let setup = fftSetupAutocorr {
            vDSP_destroy_fftsetup(setup)
        }
    }

    func reset() {
        for f in 0..<baselineHistoryFrames {
            for i in 0..<midiCount {
                scoreHistory[f][i] = 0
            }
        }
        historyIndex = 0
        for i in 0..<midiCount {
            lastOnsetMs[i] = -Double.infinity
        }
    }

    func analyze(samples: [Float], sampleRate: Double, nowMs: Double) -> FrameResult {
        let count = samples.count
        guard count > 0, sampleRate > 0 else {
            reset()
            return FrameResult(rms: 0, freq: 0, clarity: 0, topMidi: nil, candidates: [])
        }

        let envLen = min(spectralWindowN, count)
        var rmsFloat: Float = 0
        samples.withUnsafeBufferPointer { buf in
            if let base = buf.baseAddress {
                vDSP_rmsqv(base.advanced(by: count - envLen), 1, &rmsFloat, vDSP_Length(envLen))
            }
        }
        let rms = Double(rmsFloat)
        guard rms.isFinite, rms >= minEnvelopeRms else {
            reset()
            return FrameResult(rms: rms.isFinite ? rms : 0, freq: 0, clarity: 0, topMidi: nil, candidates: [])
        }

        let (freq, clarity) = detectAdaptiveMpm(samples: samples, sampleRate: sampleRate)
        let (topMidi, candidates) = detectSpectral(samples: samples, sampleRate: sampleRate, nowMs: nowMs)
        return FrameResult(rms: rms, freq: freq, clarity: clarity, topMidi: topMidi, candidates: candidates)
    }

    private func detectAdaptiveMpm(samples: [Float], sampleRate: Double) -> (Double, Double) {
        let (fastFreq, fastClarity) = detectMpm2048(samples: samples, sampleRate: sampleRate)
        if fastClarity >= adaptiveMpmStrongClarity && fastFreq >= adaptiveMpmLowBassHz {
            return (fastFreq, fastClarity)
        }
        guard samples.count > spectralWindowN else {
            return (fastFreq, fastClarity)
        }
        let (slowFreq, slowClarity) = detectMpm4096(samples: samples, sampleRate: sampleRate)
        if fastFreq <= 0 {
            return (slowFreq, slowClarity)
        }
        if slowFreq <= 0 {
            return (fastFreq, fastClarity)
        }
        if fastFreq < adaptiveMpmLowBassHz {
            return (slowFreq, slowClarity)
        }
        return slowClarity > fastClarity ? (slowFreq, slowClarity) : (fastFreq, fastClarity)
    }

    private func detectMpm2048(samples: [Float], sampleRate: Double) -> (Double, Double) {
        detectMpmWindow(
            samples: samples,
            sampleRate: sampleRate,
            windowSize: spectralWindowN,
            fftN: fastAutocorrN,
            halfN: fastAutocorrHalfN,
            log2N: fastAutocorrLog2N,
            setup: fftSetupFastAutocorr
        )
    }

    private func detectMpm4096(samples: [Float], sampleRate: Double) -> (Double, Double) {
        detectMpmWindow(
            samples: samples,
            sampleRate: sampleRate,
            windowSize: spectralN,
            fftN: autocorrN,
            halfN: autocorrHalfN,
            log2N: autocorrLog2N,
            setup: fftSetupAutocorr
        )
    }

    private func detectMpmWindow(
        samples: [Float],
        sampleRate: Double,
        windowSize: Int,
        fftN: Int,
        halfN: Int,
        log2N: vDSP_Length,
        setup: FFTSetup?
    ) -> (Double, Double) {
        guard let setupAutocorr = setup else { return (0, 0) }
        let count = samples.count
        let copyCount = min(windowSize, count)
        guard copyCount > 8 else { return (0, 0) }

        for i in 0..<fftN {
            autocorrInput[i] = 0
        }
        let srcStart = count - copyCount
        for i in 0..<copyCount {
            autocorrInput[i] = samples[srcStart + i]
        }

        var sumSqFloat: Float = 0
        autocorrInput.withUnsafeBufferPointer { buf in
            if let base = buf.baseAddress {
                vDSP_svesq(base, 1, &sumSqFloat, vDSP_Length(copyCount))
            }
        }
        let sumSqTime = Double(sumSqFloat)
        guard sumSqTime > 0 else { return (0, 0) }

        autocorrReal.withUnsafeMutableBufferPointer { realBuf in
            autocorrImag.withUnsafeMutableBufferPointer { imagBuf in
                guard let realPtr = realBuf.baseAddress, let imagPtr = imagBuf.baseAddress else { return }
                var split = DSPSplitComplex(realp: realPtr, imagp: imagPtr)
                autocorrInput.withUnsafeBytes { rawIn in
                    if let base = rawIn.bindMemory(to: DSPComplex.self).baseAddress {
                        vDSP_ctoz(base, 2, &split, 1, vDSP_Length(halfN))
                    }
                }
                vDSP_fft_zrip(setupAutocorr, &split, 1, log2N, FFTDirection(kFFTDirection_Forward))
                let dc = realPtr[0]
                let nyq = imagPtr[0]
                realPtr[0] = dc * dc
                imagPtr[0] = nyq * nyq
                for k in 1..<halfN {
                    let re = realPtr[k]
                    let im = imagPtr[k]
                    realPtr[k] = re * re + im * im
                    imagPtr[k] = 0
                }
                vDSP_fft_zrip(setupAutocorr, &split, 1, log2N, FFTDirection(kFFTDirection_Inverse))
                autocorrOutput.withUnsafeMutableBytes { rawOut in
                    if let base = rawOut.bindMemory(to: DSPComplex.self).baseAddress {
                        vDSP_ztoc(&split, 1, base, 2, vDSP_Length(halfN))
                    }
                }
            }
        }

        let r0Fft = Double(autocorrOutput[0])
        guard r0Fft > 0 else { return (0, 0) }
        let acScale = sumSqTime / r0Fft

        var m = 2.0 * sumSqTime
        for tau in 0..<copyCount {
            if m <= 0 {
                nsdf[tau] = 0
            } else {
                let rTau = Double(autocorrOutput[tau]) * acScale
                nsdf[tau] = (2.0 * rTau) / m
                let left = Double(autocorrInput[tau])
                let right = Double(autocorrInput[copyCount - 1 - tau])
                m -= left * left + right * right
            }
        }

        var keyMaxima: [Int] = []
        var lookingForMax = false
        var curMax = -Double.infinity
        var curIdx = -1
        for i in 1..<(copyCount - 1) {
            if nsdf[i - 1] <= 0 && nsdf[i] > 0 {
                lookingForMax = true
                curIdx = i
                curMax = nsdf[i]
            } else if nsdf[i - 1] > 0 && nsdf[i] <= 0 {
                lookingForMax = false
                if curIdx != -1 {
                    keyMaxima.append(curIdx)
                }
            } else if lookingForMax && nsdf[i] > curMax {
                curMax = nsdf[i]
                curIdx = i
            }
        }

        guard !keyMaxima.isEmpty else { return (0, 0) }
        var nMax = -Double.infinity
        for idx in keyMaxima {
            if nsdf[idx] > nMax { nMax = nsdf[idx] }
        }
        guard nMax > 0 else { return (0, 0) }

        let threshold = mpmKeyThreshold * nMax
        var bestTau = -1
        for idx in keyMaxima where nsdf[idx] >= threshold {
            bestTau = idx
            break
        }
        guard bestTau >= 1, bestTau < copyCount - 1 else { return (0, 0) }

        let x0 = Double(bestTau - 1)
        let x1 = Double(bestTau)
        let x2 = Double(bestTau + 1)
        let y0 = nsdf[bestTau - 1]
        let y1 = nsdf[bestTau]
        let y2 = nsdf[bestTau + 1]

        let a = y0 / 2.0 - y1 + y2 / 2.0
        let b = -(y0 / 2.0) * (x1 + x2) + y1 * (x0 + x2) - (y2 / 2.0) * (x0 + x1)
        let c = (y0 * x1 * x2) / 2.0 - y1 * x0 * x2 + (y2 * x0 * x1) / 2.0

        var refinedTau = x1
        var clarity = y1
        if abs(a) > 1e-12 {
            let xMax = -b / (2.0 * a)
            if xMax >= x0 && xMax <= x2 {
                refinedTau = xMax
                clarity = a * xMax * xMax + b * xMax + c
            }
        }
        clarity = min(1.0, max(0.0, clarity))
        guard refinedTau > 0 else { return (0, 0) }
        let freq = sampleRate / refinedTau
        guard freq.isFinite, clarity.isFinite, freq >= minPianoFreq, freq <= maxPianoFreq, clarity >= minMpmClarity else {
            return (0, 0)
        }
        return (freq, clarity)
    }

    private func detectSpectral(samples: [Float], sampleRate: Double, nowMs: Double) -> (Int?, [Int]) {
        guard let setupSpectral = fftSetupSpectral else { return (nil, []) }
        let count = samples.count
        for i in 0..<spectralN {
            spectralWindowed[i] = 0
        }
        let copyCount = min(spectralWindowN, count)
        let srcOff = count - copyCount
        let dstOff = spectralWindowN - copyCount
        for i in 0..<copyCount {
            let idx = dstOff + i
            spectralWindowed[idx] = samples[srcOff + i] * hannWindow[idx]
        }

        spectralReal.withUnsafeMutableBufferPointer { realBuf in
            spectralImag.withUnsafeMutableBufferPointer { imagBuf in
                guard let realPtr = realBuf.baseAddress, let imagPtr = imagBuf.baseAddress else { return }
                var split = DSPSplitComplex(realp: realPtr, imagp: imagPtr)
                spectralWindowed.withUnsafeBytes { rawIn in
                    if let base = rawIn.bindMemory(to: DSPComplex.self).baseAddress {
                        vDSP_ctoz(base, 2, &split, 1, vDSP_Length(spectralHalfN))
                    }
                }
                vDSP_fft_zrip(setupSpectral, &split, 1, spectralLog2N, FFTDirection(kFFTDirection_Forward))
                let invWindow = Float(1.0 / Double(spectralWindowN))
                let scale = Float(2.0 / Double(spectralWindowN))
                mag[0] = abs(realPtr[0]) * invWindow
                mag[spectralHalfN] = abs(imagPtr[0]) * invWindow
                for k in 1..<spectralHalfN {
                    mag[k] = hypot(realPtr[k], imagPtr[k]) * scale
                }
            }
        }

        let binFreq = sampleRate / Double(spectralN)
        let nyquist = sampleRate * 0.5
        let loBandBin = max(1, Int(floor((midiFreqs[0] * 0.9) / binFreq)))
        let hiBandBin = min(
            spectralHalfN - 1,
            Int(ceil(min(nyquist - binFreq, midiFreqs[midiCount - 1] * 2.1) / binFreq))
        )
        var bandCount = 0
        if hiBandBin >= loBandBin {
            for b in loBandBin...hiBandBin {
                bandScratch[bandCount] = mag[b]
                bandCount += 1
            }
        }
        var noiseFloor = 0.0
        if bandCount > 0 {
            let sorted = bandScratch[0..<bandCount].sorted()
            noiseFloor = Double(sorted[bandCount >> 1])
        }

        let minScore = max(absMinScore, noiseFloor * noiseFloorMult)
        let minF1ForSuppress = max(absMinScore * 0.5, noiseFloor * 3.0)
        let delayedBaseline = scoreHistory[historyIndex]

        for idx in 0..<midiCount {
            let f0 = midiFreqs[idx]
            var total = 0.0
            var f1 = 0.0
            for (hIdx, weight) in harmonicWeights.enumerated() {
                let harmonicFreq = f0 * Double(hIdx + 1)
                if harmonicFreq >= nyquist { break }
                let centerBin = Int((harmonicFreq / binFreq).rounded())
                let bLo = max(1, centerBin - 1)
                let bHi = min(spectralHalfN - 1, centerBin + 1)
                var peak: Float = 0
                if bHi >= bLo {
                    for b in bLo...bHi where mag[b] > peak {
                        peak = mag[b]
                    }
                }
                let peakD = Double(peak)
                if hIdx == 0 { f1 = peakD }
                total += peakD * weight
            }
            scores[idx] = total
            f1Energy[idx] = f1
            flux[idx] = max(0, total - delayedBaseline[idx])
        }

        var topIdx = -1
        var topScore = minScore
        for idx in 0..<midiCount where scores[idx] > topScore {
            topScore = scores[idx]
            topIdx = idx
        }
        if topIdx != -1 {
            if topIdx >= 12 {
                let subIdx = topIdx - 12
                if scores[subIdx] >= scores[topIdx] * 0.8,
                   f1Energy[subIdx] >= f1Energy[topIdx] * 0.22,
                   f1Energy[subIdx] >= minF1ForSuppress {
                    topIdx = subIdx
                }
            }
            if topIdx + 12 < midiCount {
                let octIdx = topIdx + 12
                if scores[octIdx] > scores[topIdx] * 1.1,
                   f1Energy[octIdx] > f1Energy[topIdx] * 3.0,
                   f1Energy[topIdx] < minF1ForSuppress {
                    topIdx = octIdx
                }
            }
        }
        let topMidi = topIdx == -1 ? nil : minSpectralMidi + topIdx

        var rawIndices: [Int] = []
        for idx in 0..<midiCount {
            isRawCandidate[idx] = false
            if scores[idx] >= minScore,
               f1Energy[idx] >= minF1ForSuppress * 0.8,
               f1Energy[idx] >= scores[idx] * 0.04,
               flux[idx] >= delayedBaseline[idx] * fluxBaselineRatio + minFlux,
               nowMs - lastOnsetMs[idx] >= onsetCooldownMs {
                isRawCandidate[idx] = true
                rawIndices.append(idx)
            }
        }

        var filteredIndices: [Int] = []
        for idx in rawIndices {
            var suppressed = false
            if (idx >= 1 && scores[idx - 1] >= scores[idx] * 1.05) ||
               (idx + 1 < midiCount && scores[idx + 1] >= scores[idx] * 1.05) {
                suppressed = true
            }
            if !suppressed, idx >= 12 {
                let lowerIdx = idx - 12
                if f1Energy[lowerIdx] >= minF1ForSuppress,
                   f1Energy[lowerIdx] >= f1Energy[idx] * 0.25,
                   scores[lowerIdx] >= scores[idx] * 0.75,
                   (isRawCandidate[lowerIdx] || scores[lowerIdx] >= scores[idx] * 0.95) {
                    suppressed = true
                }
            }
            if !suppressed, idx + 12 < midiCount {
                let upperIdx = idx + 12
                if scores[upperIdx] > scores[idx] * 1.15,
                   f1Energy[idx] < minF1ForSuppress,
                   f1Energy[upperIdx] > f1Energy[idx] * 3.0 {
                    suppressed = true
                }
            }
            if !suppressed, idx >= 19 {
                let rootIdx = idx - 19
                if f1Energy[rootIdx] >= minF1ForSuppress,
                   scores[rootIdx] >= scores[idx] * 2.2,
                   (isRawCandidate[rootIdx] || f1Energy[rootIdx] >= f1Energy[idx] * 0.6) {
                    suppressed = true
                }
            }
            if !suppressed, topIdx != -1, idx != topIdx,
               scores[idx] < topScore * 0.25,
               f1Energy[idx] < f1Energy[topIdx] * 0.05 {
                suppressed = true
            }
            if !suppressed {
                filteredIndices.append(idx)
            }
        }

        filteredIndices.sort { flux[$0] > flux[$1] }
        let chosen = Array(filteredIndices.prefix(maxOnsetsPerFrame))
        var onsetMidis: [Int] = []
        for idx in chosen {
            lastOnsetMs[idx] = nowMs
            onsetMidis.append(minSpectralMidi + idx)
        }

        for idx in 0..<midiCount {
            scoreHistory[historyIndex][idx] = scores[idx]
        }
        historyIndex = (historyIndex + 1) % baselineHistoryFrames

        return (topMidi, onsetMidis)
    }
}

@objc(MaestroAudioPlugin)
public class MaestroAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MaestroAudioPlugin"
    public let jsName = "MaestroAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startMic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopMic", returnType: CAPPluginReturnPromise)
    ]

    private let micEngine = NativeMicEngine()

    @objc override public func load() {
        super.load()
        micEngine.onFrame = { [weak self] rms, freq, clarity, topMidi, candidates in
            var data: [String: Any] = [
                "rms": rms,
                "freq": freq,
                "clarity": clarity,
                "candidates": candidates
            ]
            data["topMidi"] = topMidi ?? NSNull()
            self?.notifyListeners("pitch", data: data)
        }
    }

    @objc func setSession(_ call: CAPPluginCall) {
        let requested = call.getBool("recording") ?? false
        DispatchQueue.main.async {
            let recording = requested || self.micEngine.isActive
            do {
                try MaestroAudioSession.apply(recording: recording)
                call.resolve()
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func startMic(_ call: CAPPluginCall) {
        micEngine.start { error in
            if let error {
                call.reject(error.localizedDescription)
            } else {
                call.resolve([:])
            }
        }
    }

    @objc func stopMic(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.micEngine.stop()
            call.resolve([:])
        }
    }
}

final class MidiEngine {
    private let queue = DispatchQueue(label: "com.rico.maestroai.midi")
    private var client = MIDIClientRef()
    private var port = MIDIPortRef()
    private var connected: [Int32: MIDIEndpointRef] = [:]
    var onInputs: (([String: Any]) -> Void)?
    var onMessage: (([String: Any]) -> Void)?

    private var scanMessage = ""

    func start() -> OSStatus {
        queue.sync {
            if client == 0 {
                let result = MIDIClientCreateWithBlock("MaestroAI" as CFString, &client) { [weak self] _ in
                    self?.refresh()
                }
                guard result == noErr else { return result }
            }
            if port == 0 {
                let result = MaestroCreateMIDIInput(client, &port) { [weak self] source, status, first, second in
                    let id = String(Int32(truncatingIfNeeded: Int(bitPattern: source)))
                    DispatchQueue.main.async { [weak self] in
                        self?.onMessage?(["id": id, "data": [Int(status), Int(first), Int(second)]])
                    }
                }
                guard result == noErr else { return result }
            }
            refreshLocked()
            return noErr
        }
    }

    func refresh() {
        queue.async { [weak self] in
            self?.refreshLocked()
        }
    }

    func scanResult() -> [String: Any] {
        queue.sync { snapshot() }
    }

    private func snapshot() -> [String: Any] {
        ["inputs": connected.values.sorted().map(describe), "scanMessage": scanMessage]
    }

    private func isOnline(_ endpoint: MIDIEndpointRef) -> Bool {
        var offline: Int32 = 0
        let status = MIDIObjectGetIntegerProperty(endpoint, kMIDIPropertyOffline, &offline)
        return !(status == noErr && offline != 0)
    }

    private func refreshLocked() {
        guard port != 0 else { return }
        var live: [Int32: MIDIEndpointRef] = [:]
        var sources = Set((0..<MIDIGetNumberOfSources()).map { MIDIGetSource($0) })
        var devices: [String] = []
        for i in 0..<MIDIGetNumberOfDevices() {
            let device = MIDIGetDevice(i)
            guard device != 0, isOnline(device) else { continue }
            if let name = stringProperty(device, kMIDIPropertyName) { devices.append(name) }
            for j in 0..<MIDIDeviceGetNumberOfEntities(device) {
                let entity = MIDIDeviceGetEntity(device, j)
                for k in 0..<MIDIEntityGetNumberOfSources(entity) {
                    sources.insert(MIDIEntityGetSource(entity, k))
                }
            }
        }
        scanMessage = devices.isEmpty
            ? "iOS sees no MIDI device. Unlock the iPhone, power on your piano and reconnect its USB TO HOST cable, then scan again."
            : "iOS sees \(devices.joined(separator: ", ")), but it has no available MIDI input."
        for source in sources where source != 0 && isOnline(source) {
            let unique = uniqueId(source)
            if connected[unique] != source {
                let result = MIDIPortConnectSource(port, source, UnsafeMutableRawPointer(bitPattern: Int(unique)))
                guard result == noErr else {
                    let name = stringProperty(source, kMIDIPropertyDisplayName) ?? "the piano"
                    scanMessage = "iOS sees \(name), but could not open its MIDI input (\(result))."
                    continue
                }
            }
            live[unique] = source
        }
        for (unique, source) in connected where live[unique] != source {
            MIDIPortDisconnectSource(port, source)
        }
        connected = live
        let result = snapshot()
        DispatchQueue.main.async { [weak self] in
            self?.onInputs?(result)
        }
    }

    private func uniqueId(_ endpoint: MIDIEndpointRef) -> Int32 {
        var unique: Int32 = 0
        MIDIObjectGetIntegerProperty(endpoint, kMIDIPropertyUniqueID, &unique)
        if unique == 0 {
            unique = Int32(bitPattern: endpoint)
        }
        return unique
    }

    private func stringProperty(_ endpoint: MIDIEndpointRef, _ key: CFString) -> String? {
        var value: Unmanaged<CFString>?
        let status = MIDIObjectGetStringProperty(endpoint, key, &value)
        guard status == noErr, let value else { return nil }
        let text = (value.takeRetainedValue() as String).trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }

    private func describe(_ endpoint: MIDIEndpointRef) -> [String: Any] {
        let name = stringProperty(endpoint, kMIDIPropertyDisplayName)
            ?? stringProperty(endpoint, kMIDIPropertyName)
            ?? "MIDI keyboard"
        let manufacturer = stringProperty(endpoint, kMIDIPropertyManufacturer) ?? "Generic MIDI"
        return [
            "id": String(uniqueId(endpoint)),
            "name": name,
            "manufacturer": manufacturer,
            "state": "connected"
        ]
    }
}

@objc(MaestroMidiPlugin)
public class MaestroMidiPlugin: CAPPlugin, CAPBridgedPlugin, UIAdaptivePresentationControllerDelegate {
    public let identifier = "MaestroMidiPlugin"
    public let jsName = "MaestroMidi"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "requestAccess", returnType: CAPPluginReturnPromise)
    ]

    private let engine = MidiEngine()

    @objc override public func load() {
        super.load()
        engine.onInputs = { [weak self] result in
            self?.notifyListeners("state", data: result)
        }
        engine.onMessage = { [weak self] payload in
            self?.notifyListeners("message", data: payload)
        }
    }

    @objc func requestAccess(_ call: CAPPluginCall) {
        let presentBluetooth = call.getBool("presentBluetooth") ?? false
        let status = engine.start()
        guard status == noErr else {
            call.resolve(["inputs": [], "scanMessage": "Core MIDI could not start (\(status)). Reopen Maestro and scan again."])
            return
        }
        func finishScan(_ remaining: Int) {
            let result = engine.scanResult()
            if remaining > 0, (result["inputs"] as? [[String: Any]])?.isEmpty == true {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                    self.engine.refresh()
                    finishScan(remaining - 1)
                }
            } else {
                call.resolve(result)
            }
        }
        finishScan(call.getBool("rescan") == true && !presentBluetooth ? 5 : 0)
        if presentBluetooth {
            DispatchQueue.main.async { [weak self] in
                self?.presentBluetoothPicker()
            }
        }
    }

    private func presentBluetoothPicker() {
        guard let controller = bridge?.viewController, controller.presentedViewController == nil else { return }
        let browser = CABTMIDICentralViewController()
        browser.navigationItem.rightBarButtonItem = UIBarButtonItem(
            barButtonSystemItem: .done,
            target: self,
            action: #selector(dismissBluetoothPicker)
        )
        let navigation = UINavigationController(rootViewController: browser)
        navigation.modalPresentationStyle = .pageSheet
        navigation.presentationController?.delegate = self
        controller.present(navigation, animated: true)
    }

    @objc private func dismissBluetoothPicker() {
        bridge?.viewController?.dismiss(animated: true) { [weak self] in
            self?.engine.refresh()
        }
    }

    @objc public func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        engine.refresh()
    }
}

@objc(MaestroAppPlugin)
public class MaestroAppPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MaestroAppPlugin"
    public let jsName = "MaestroApp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setIdleDisabled", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareFile", returnType: CAPPluginReturnPromise)
    ]

    @objc func setIdleDisabled(_ call: CAPPluginCall) {
        let disabled = call.getBool("disabled") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = disabled
            call.resolve()
        }
    }

    @objc func shareFile(_ call: CAPPluginCall) {
        let filename = call.getString("filename") ?? "Maestro.pdf"
        let base64 = call.getString("base64") ?? ""
        guard let data = Data(base64Encoded: base64), !data.isEmpty else {
            call.reject("Nothing to share")
            return
        }
        let safeName = filename.replacingOccurrences(of: "/", with: "-")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)
        do {
            try data.write(to: url, options: .atomic)
        } catch {
            call.reject(error.localizedDescription)
            return
        }
        DispatchQueue.main.async {
            guard let controller = self.bridge?.viewController else {
                call.reject("No view")
                return
            }
            let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            if let popover = activity.popoverPresentationController {
                popover.sourceView = controller.view
                popover.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
            }
            controller.present(activity, animated: true)
            call.resolve()
        }
    }
}

@objc(MaestroBridgeViewController)
class MaestroBridgeViewController: CAPBridgeViewController {
    private var interruptionObserver: NSObjectProtocol?

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(MaestroAudioPlugin())
        bridge?.registerPluginInstance(MaestroMidiPlugin())
        bridge?.registerPluginInstance(MaestroAppPlugin())
        observeAudioInterruptions()
    }

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let configuration = super.webViewConfiguration(for: instanceConfiguration)
        // WKWebsiteDataStore.default() is persistent, so localStorage survives relaunch.
        configuration.websiteDataStore = WKWebsiteDataStore.default()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        return configuration
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        configureWebViewChrome()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        configureWebViewChrome()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        publishSafeArea()
    }

    private func configureWebViewChrome() {
        guard let webView else { return }
        webView.allowsLinkPreview = false
        webView.allowsBackForwardNavigationGestures = false
        webView.isOpaque = true
        webView.backgroundColor = UIColor(red: 246.0 / 255.0, green: 243.0 / 255.0, blue: 236.0 / 255.0, alpha: 1)
        webView.scrollView.bounces = false
        webView.scrollView.alwaysBounceVertical = false
        webView.scrollView.alwaysBounceHorizontal = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
    }

    private func observeAudioInterruptions() {
        if interruptionObserver != nil { return }
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            let type = raw.flatMap(AVAudioSession.InterruptionType.init(rawValue:))
            guard type == .ended else { return }
            try? MaestroAudioSession.apply(recording: MaestroAudioSession.isRecording, force: true)
            self?.webView?.evaluateJavaScript("window.__maestroResumeAudio && window.__maestroResumeAudio()", completionHandler: nil)
        }
    }

    private func publishSafeArea() {
        let insets = view.safeAreaInsets
        let script = """
        (function(){
          var root = document.documentElement;
          if (!root) return;
          root.style.setProperty('--maestro-safe-top', '\(insets.top)px');
          root.style.setProperty('--maestro-safe-right', '\(insets.right)px');
          root.style.setProperty('--maestro-safe-bottom', '\(insets.bottom)px');
          root.style.setProperty('--maestro-safe-left', '\(insets.left)px');
        })();
        """
        webView?.evaluateJavaScript(script, completionHandler: nil)
    }
}
