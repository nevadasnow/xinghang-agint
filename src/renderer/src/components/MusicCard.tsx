import { useEffect, useState } from 'react'
import { musicStore, useMusic } from '../state/musicStore'
import PlaylistModal from './PlaylistModal'

/**
 * 首页音乐模块（曲库播放器）。
 *
 * 曲库来自「工程根/背景音乐」目录（主进程扫描，mp3 / wav / m4a / flac / ogg 等），
 * 经 skmusic:// 协议播放；播放状态由全局 musicStore 维护，
 * 与左侧栏音乐区共享同一 Audio 实例——切到任何界面音乐都不中断。
 *
 * 视觉：唱片感封面 + 均衡器状态 + 圆形主播放键 + 带序号的曲目列表。
 * 配色全部走主题 token（--sk-accent / --sk-* / --text-*），随浅色/深色/彩色主题自适应。
 */

function fmt(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 播放中的均衡器跳动条（纯装饰，暂停/无曲目时不渲染） */
function Equalizer() {
  return (
    <span className="music-eq" aria-hidden="true">
      <i /><i /><i /><i />
    </span>
  )
}

export default function MusicCard() {
  const { tracks, index, track, playing, vol, dur, cur, loaded, error, mode } = useMusic()
  const [showPlaylist, setShowPlaylist] = useState(false)

  useEffect(() => {
    void musicStore.loadTracks()
  }, [])

  const pct = dur > 0 ? (cur / dur) * 100 : 0

  /** 进度跳转（点击 / 拖动共用） */
  function seekTo(e: { clientX: number }, el: HTMLDivElement): void {
    if (!dur) return
    const r = el.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
    musicStore.seek(ratio * dur)
  }
  function onSeekDown(e: React.PointerEvent<HTMLDivElement>): void {
    if (!dur) return
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.classList.add('dragging')
    seekTo(e, e.currentTarget)
  }
  function onSeekMove(e: React.PointerEvent<HTMLDivElement>): void {
    if (e.buttons !== 1) return
    seekTo(e, e.currentTarget)
  }
  function onSeekUp(e: React.PointerEvent<HTMLDivElement>): void {
    e.currentTarget.classList.remove('dragging')
  }

  const modeTip = mode === 'order' ? '顺序播放' : mode === 'single' ? '单曲循环' : '随机播放'

  return (
    <section className="card music-card">
      <div className="card-h">
        <span className="card-t">音乐</span>
        <span className="card-x">
          {track ? `${index + 1} / ${tracks.length} 首` : loaded ? '曲库为空' : '扫描曲库…'}
        </span>
      </div>

      {/* 唱片封面 + 当前曲目信息 */}
      <div className="music-body">
        <div className={'music-art' + (playing ? ' on' : '')} aria-hidden="true">
          <svg viewBox="0 0 100 100" className="music-art-star" focusable="false">
            <path d="M50 8 L57 38 L88 50 L57 62 L50 92 L43 62 L12 50 L43 38 Z" fill="currentColor" />
          </svg>
        </div>
        <div className="music-meta">
          <div className="music-title" title={track ? track.name : undefined}>
            {track ? track.name : loaded ? '还没有音乐文件' : '正在扫描背景音乐…'}
          </div>
          <div className="music-status">
            {playing && <Equalizer />}
            <span>
              {track
                ? playing
                  ? '正在播放'
                  : '已暂停 · 点击播放'
                : loaded
                  ? '把音频文件放进「背景音乐」目录'
                  : '正在读取本地曲库…'}
            </span>
          </div>
          <div className="music-sub">本地曲库 · {tracks.length} 首</div>
        </div>
      </div>

      {/* 进度：两端时间 + 中间可拖动条 */}
      <div className="music-progress">
        <span className="music-time">{track ? fmt(cur) : '0:00'}</span>
        <div
          className="music-seek"
          onPointerDown={onSeekDown}
          onPointerMove={onSeekMove}
          onPointerUp={onSeekUp}
          onPointerCancel={onSeekUp}
          role="presentation"
        >
          <i style={{ width: `${pct}%` }} />
        </div>
        <span className="music-time">{track ? fmt(dur) : '0:00'}</span>
      </div>

      {/* 控制：圆形主播放键 + 上下曲 + 模式 */}
      <div className="music-ops">
        <button className="music-btn" type="button" onClick={() => musicStore.prev()} disabled={tracks.length < 2} data-tip="上一首" aria-label="上一首">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M6 5h2.5v14H6zM20 5v14L9 12z" /></svg>
        </button>
        <button
          className="music-btn primary"
          type="button"
          onClick={() => musicStore.toggle()}
          disabled={!track}
          data-tip={playing ? '暂停' : '播放'}
          aria-label={playing ? '暂停' : '播放'}
        >
          {playing ? (
            <svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true"><path d="M6.5 5h4.2v14H6.5zM13.3 5h4.2v14h-4.2z" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" /></svg>
          )}
        </button>
        <button className="music-btn" type="button" onClick={() => musicStore.next()} disabled={tracks.length < 2} data-tip="下一首" aria-label="下一首">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M15.5 5H18v14h-2.5zM4 5v14l11-7z" /></svg>
        </button>
        <button
          className={'music-btn mode' + (mode !== 'order' ? ' on' : '')}
          type="button"
          onClick={() => musicStore.cycleMode()}
          title={`播放模式：${modeTip}，点击切换`}
          data-tip={`${modeTip} · 点击切换`}
          aria-label={`播放模式：${modeTip}`}
        >
          {mode === 'order' ? '顺序' : mode === 'single' ? '单曲' : '随机'}
        </button>
      </div>

      {/* 曲目列表：点击即播放；当前曲目用均衡器条 + 时长 */}
      <div className="music-list">
        {tracks.length === 0 ? (
          <p className="music-hint">
            {loaded
              ? '曲库为空：请在「背景音乐」目录放入音频文件（mp3 / wav / m4a / flac / ogg）。'
              : '正在读取本地曲库…'}
          </p>
        ) : (
          tracks.map((t, i) => (
            <button
              key={t.url}
              type="button"
              className={'music-track' + (i === index ? ' on' : '')}
              onClick={() => musicStore.playAt(i)}
              title={t.name}
            >
              <span className="mt-ic">
                {i === index && playing ? (
                  <span className="mt-eq" aria-hidden="true"><i /><i /><i /></span>
                ) : (
                  <span className="mt-num">{i + 1}</span>
                )}
              </span>
              <span className="mt-name">{t.name}</span>
              {i === index && <span className="mt-time">{track ? fmt(dur) : '0:00'}</span>}
            </button>
          ))
        )}
      </div>

      {/* 页脚：音量 + 歌单 */}
      <div className="music-foot">
        <div className="music-vol">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4zM17 9c1.2 1.7 1.2 4.3 0 6l1.4 1.4c2-2.3 2-6.5 0-8.8L17 9z" /></svg>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={vol}
            onChange={(e) => musicStore.setVol(Number(e.target.value))}
            aria-label="音量"
          />
          <span>{Math.round(vol * 100)}%</span>
        </div>
        <button
          className="music-btn music-playlist"
          type="button"
          onClick={() => setShowPlaylist(true)}
          disabled={!loaded}
          data-tip="打开歌单"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M4 6h16v2H4zM4 11h16v2H4zM4 16h11v2H4z" /></svg>
          歌单
        </button>
      </div>

      <PlaylistModal open={showPlaylist} onClose={() => setShowPlaylist(false)} />

      {error && <p className="music-hint" style={{ color: 'var(--danger)' }}>{error}</p>}
      <p className="music-hint music-footnote">支持 mp3 / wav / m4a / flac / ogg；本地播放 · 不上传。</p>
    </section>
  )
}
