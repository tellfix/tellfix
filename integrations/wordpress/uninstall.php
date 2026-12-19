<?php
/**
 * Runs when the plugin is deleted from the Plugins screen: removes its one
 * option, on every site of a multisite network.
 *
 * @package Tellfix
 */

if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

if ( is_multisite() ) {
	foreach ( get_sites( array( 'fields' => 'ids', 'number' => 0 ) ) as $tellfix_site_id ) {
		switch_to_blog( $tellfix_site_id );
		delete_option( 'tellfix_settings' );
		restore_current_blog();
	}
} else {
	delete_option( 'tellfix_settings' );
}
