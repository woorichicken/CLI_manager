import React from 'react'
import { Download, Loader2, RefreshCw } from 'lucide-react'

export type UpdateStatus = 'available' | 'downloading' | 'ready' | 'failed'

const TITLES: Record<UpdateStatus, string> = {
    available: 'Update Available',
    downloading: 'Update Available',
    ready: 'Update Ready',
    failed: 'Download Failed'
}

interface UpdateNotificationProps {
    status: UpdateStatus
    version?: string
    optional?: boolean
    percent?: number
    error?: string
    onDownload?: () => void
    onInstall?: () => void
    onLater?: () => void
}

export const UpdateNotification: React.FC<UpdateNotificationProps> = ({
    status,
    version,
    optional,
    percent = 0,
    error,
    onDownload = () => {},
    onInstall = () => {},
    onLater = () => {}
}) => {
    return (
        <div className="fixed bottom-4 left-4 z-50 animate-fade-in" data-update-notification={status}>
            <div className="bg-[#1e1e1e] border border-white/10 rounded-lg shadow-lg p-2.5 w-[240px] flex flex-col gap-2 backdrop-blur-md bg-opacity-90">
                <div className="flex flex-col gap-0.5 px-0.5">
                    <h3 className="text-sm font-medium text-white">
                        {TITLES[status]}
                    </h3>
                    {version && <span className="text-xs text-gray-400">v{version}{optional && ' · Optional'}</span>}
                </div>

                {/* Download Progress */}
                {status === 'downloading' && (
                    <div className="space-y-1">
                        <div className="flex items-center gap-1.5 text-xs text-blue-400">
                            <Loader2 size={12} className="animate-spin" />
                            <span>Downloading... {percent}%</span>
                        </div>
                        <div className="h-1.5 bg-white/10 rounded-full overflow-hidden">
                            <div
                                className="h-full bg-blue-500 transition-all duration-300"
                                style={{ width: `${percent}%` }}
                            />
                        </div>
                    </div>
                )}

                {status === 'failed' && error && (
                    <p className="px-0.5 text-xs text-red-300 line-clamp-2 break-words" title={error} data-update-error>
                        {error}
                    </p>
                )}

                {/* Buttons */}
                {status !== 'downloading' && (
                    <div className="flex gap-2">
                        <button
                            onClick={onLater}
                            className="flex-1 px-2 py-1.5 rounded text-xs font-medium text-gray-400 hover:text-white hover:bg-white/5 transition-colors"
                        >
                            Later
                        </button>

                        {status === 'available' && (
                            <button
                                onClick={onDownload}
                                className="flex-1 px-2 py-1.5 rounded text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors flex items-center justify-center gap-1"
                            >
                                <Download size={12} />
                                Download
                            </button>
                        )}

                        {status === 'failed' && (
                            <button
                                onClick={onDownload}
                                className="flex-1 px-2 py-1.5 rounded text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors flex items-center justify-center gap-1"
                            >
                                <RefreshCw size={12} />
                                Try Again
                            </button>
                        )}

                        {status === 'ready' && (
                            <button
                                onClick={onInstall}
                                className="flex-1 px-2 py-1.5 rounded text-xs font-medium bg-green-600 hover:bg-green-500 text-white transition-colors"
                            >
                                Install
                            </button>
                        )}
                    </div>
                )}
            </div>
        </div>
    )
}
